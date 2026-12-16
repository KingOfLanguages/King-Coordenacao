// ─────────────────────────────────────────────────────────────────────────────
// Edge Function: lembrete-lancamento
//
// E-mail pra quem tem mais de 10 aulas sem lançar: segunda, quarta e sexta. Quem
// recebe, quando e por quê está na migration 20260820; o visual, em email.ts.
//
// Dois jeitos de chamar:
//   pelo cron   POST {} com a chave de serviço (20260821, 8h15 e 8h45).
//               Responde na hora e trabalha em segundo plano: o pg_net desiste de
//               esperar em 5 s. O resultado fica em lembrete_lancamento_rodadas/itens.
//   pela tela   POST { teste: true } com a sessão de coordenação/admin. Manda as
//               quatro versões só para o e-mail de quem clicou.
//
// Travas:
//   • modo 'ensaio' (o padrão) grava a lista e não manda nada;
//   • dado do King com mais de 3 h não serve: alguém que já lançou seria cobrado;
//   • um e-mail por professor por dia (chave de lembrete_lancamento_itens);
//   • não grava em email_disparos, para não travar o convite de reunião.
//
// Secrets: BREVO_API_KEY, BREVO_FROM_EMAIL, BREVO_FROM_NAME; APP_URL opcional.
// ─────────────────────────────────────────────────────────────────────────────

import { serve }        from 'https://deno.land/std@0.208.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { jsonPara, preflight, semSufixoInicio } from '../_shared/portal.ts'
import { assunto, montarHtml, tipoDoDia, type Tipo } from './email.ts'

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined

const SITE_URL = Deno.env.get('APP_URL') ?? 'https://projeto-king-coord.vercel.app'
const MAX_IDADE_DADO_MS = 3 * 3_600_000
const EM_PARALELO = 4
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/

/** Quem recebe o resultado no sino — os mesmos do disparo em massa. */
const AVISAR = [
  'a7c2aa59-aa92-46a4-abdd-2bf8984b1091', // João Marcos Duarte
  '50dde148-99d3-4448-aaa0-1e0367ea2ae9', // Igor Hebling Sallowicz
]

// deno-lint-ignore no-explicit-any
type Admin = any
type Config = { modo: 'desligado' | 'ensaio' | 'envio'; limite: number }
type Alvo = {
  professor_id: string; nome: string; email: string | null; coordenador: string | null
  aulas: number; dias: number | null; trancada: boolean
}

const hojeSP = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' })

/** Papel do JWT que chegou. A assinatura já foi conferida pela plataforma
 *  (verify_jwt), então ler o papel do payload é seguro. */
function papelDoToken(req: Request): string | null {
  const payload = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '').split('.')[1]
  if (!payload) return null
  try {
    const b64 = payload.replace(/-/g, '+').replace(/_/g, '/')
    return JSON.parse(atob(b64 + '='.repeat((4 - b64.length % 4) % 4))).role ?? null
  } catch {
    return null
  }
}

/** Manda pelo Brevo. Devolve o erro, ou null se foi aceito. */
async function mandar(
  chave: string, para: { email: string; nome: string }, titulo: string, html: string, coordenador: string | null,
): Promise<string | null> {
  const endereco = Deno.env.get('BREVO_FROM_EMAIL') ?? 'coordenacaoking.agenda@gmail.com'
  const padrao   = Deno.env.get('BREVO_FROM_NAME')  ?? 'KOL - King Of Languages'
  try {
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': chave, 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({
        sender:      { name: coordenador ? `${coordenador} · King` : padrao, email: endereco },
        replyTo:     { email: endereco, name: padrao },
        to:          [{ email: para.email, name: para.nome }],
        subject:     titulo,
        htmlContent: html,
      }),
    })
    if (!res.ok) return `Brevo ${res.status}: ${(await res.text()).slice(0, 300)}`
    await res.body?.cancel()
    return null
  } catch (e) {
    return e instanceof Error ? e.message : 'erro de rede'
  }
}

async function avisar(admin: Admin, titulo: string, corpo: string) {
  const { error } = await admin.from('notificacoes').insert(AVISAR.map(id => ({
    user_id: id, tipo: 'lembrete_lancamento', titulo, corpo, link: '/acompanhamento',
  })))
  if (error) console.error('[lembrete-lancamento] falhou ao avisar no sino:', error.message)
}

// ─── A rodada do dia ─────────────────────────────────────────────────────────
async function rodar(admin: Admin, chave: string, dia: string, tipo: Tipo, cfg: Config) {
  const modo = cfg.modo as 'ensaio' | 'envio'
  const { data: rodada, error: rErr } = await admin
    .from('lembrete_lancamento_rodadas').insert({ dia, tipo, modo }).select('id').single()
  if (rErr) throw new Error(`rodada: ${rErr.message}`)

  try {
    // O King atualizou há pouco? Sem isto, quem já lançou seria cobrado.
    const { data: ult, error: uErr } = await admin
      .from('professor_acompanhamento').select('api_atualizado_em')
      .not('api_atualizado_em', 'is', null)
      .order('api_atualizado_em', { ascending: false }).limit(1).maybeSingle()
    if (uErr) throw new Error(`sincronização: ${uErr.message}`)
    if (!ult || Date.now() - new Date(ult.api_atualizado_em).getTime() > MAX_IDADE_DADO_MS) {
      throw new Error('Os dados do King estão desatualizados há mais de 3 horas.')
    }

    const { data, error } = await admin.rpc('lembrete_lancamento_alvos')
    if (error) throw new Error(`lista: ${error.message}`)
    const alvos = (data ?? []) as Alvo[]

    // Libera o que ainda pode ser tentado hoje (ensaio, recusado, sem e-mail…).
    // 'enviado' e 'enviando' ficam: são eles que impedem o segundo e-mail.
    const { error: dErr } = await admin.from('lembrete_lancamento_itens')
      .delete().eq('dia', dia).not('resultado', 'in', '(enviado,enviando)')
    if (dErr) throw new Error(`limpeza: ${dErr.message}`)

    const { data: jaForam, error: jErr } = await admin.from('lembrete_lancamento_itens')
      .select('professor_id, email').eq('dia', dia)
    if (jErr) throw new Error(`enviados do dia: ${jErr.message}`)
    const professoresFeitos = new Set((jaForam ?? []).map((i: { professor_id: string }) => i.professor_id))
    const enderecos = new Set((jaForam ?? []).map((i: { email: string | null }) => (i.email ?? '').toLowerCase()))
    let vagas = cfg.limite - professoresFeitos.size

    const linhas = alvos.filter(a => !professoresFeitos.has(a.professor_id)).map(a => {
      const email = (a.email ?? '').trim()
      let resultado: string
      if (!EMAIL_RE.test(email))                    resultado = 'sem_email'
      else if (enderecos.has(email.toLowerCase()))  resultado = 'repetido'
      else if (vagas <= 0)                          resultado = 'fora_do_limite'
      else {
        resultado = modo === 'envio' ? 'enviando' : 'ensaio'
        enderecos.add(email.toLowerCase())
        vagas--
      }
      return { alvo: a, email, item: {
        dia, professor_id: a.professor_id, rodada_id: rodada.id, email: email || null,
        aulas: a.aulas, dias: a.dias, trancada: a.trancada, resultado,
      } }
    })

    // Reserva antes de mandar. Se outra execução já pegou alguém, o insert falha
    // inteiro e ninguém recebe em dobro.
    if (linhas.length) {
      const { error: iErr } = await admin.from('lembrete_lancamento_itens').insert(linhas.map(l => l.item))
      if (iErr) throw new Error(`reserva: ${iErr.message}`)
    }

    let enviados = 0, falhas = 0
    const paraMandar = linhas.filter(l => l.item.resultado === 'enviando')
    for (let i = 0; i < paraMandar.length; i += EM_PARALELO) {
      await Promise.all(paraMandar.slice(i, i + EM_PARALELO).map(async ({ alvo, email }) => {
        const primeiroNome = semSufixoInicio(alvo.nome).split(' ')[0] || 'Professor(a)'
        const erro = await mandar(
          chave, { email, nome: primeiroNome }, assunto(tipo, alvo.trancada, alvo.aulas),
          montarHtml({ tipo, trancada: alvo.trancada, primeiroNome, aulas: alvo.aulas, coordenador: alvo.coordenador, siteUrl: SITE_URL }),
          alvo.coordenador,
        )
        if (erro) { falhas++; console.error(`[lembrete-lancamento] ${alvo.professor_id}: ${erro}`) }
        else enviados++
        const { error: gErr } = await admin.from('lembrete_lancamento_itens')
          .update({ resultado: erro ? 'falha' : 'enviado', erro })
          .eq('dia', dia).eq('professor_id', alvo.professor_id)
        if (gErr) console.error(`[lembrete-lancamento] ${alvo.professor_id}: não gravou o resultado: ${gErr.message}`)
      }))
    }

    await admin.from('lembrete_lancamento_rodadas')
      .update({ concluida_em: new Date().toISOString() }).eq('id', rodada.id)

    const semEmail = linhas.filter(l => l.item.resultado === 'sem_email').length
    const cortados = linhas.filter(l => l.item.resultado === 'fora_do_limite').length
    console.log(`[lembrete-lancamento] ${tipo}/${modo}: ${alvos.length} na lista, ${enviados} enviados, ${falhas} recusados, ${semEmail} sem e-mail, ${cortados} fora do limite`)
    if (enviados || falhas) {
      await avisar(admin, `Lembrete de lançamento: ${enviados} enviado${enviados === 1 ? '' : 's'}`, [
        `${alvos.length} professores na lista de ${tipo}`,
        falhas   && `${falhas} recusado${falhas === 1 ? '' : 's'}`,
        semEmail && `${semEmail} sem e-mail válido`,
        cortados && `${cortados} fora do limite do dia`,
      ].filter(Boolean).join(' · '))
    }
  } catch (e) {
    const erro = e instanceof Error ? e.message : String(e)
    console.error('[lembrete-lancamento] parou:', erro)
    await admin.from('lembrete_lancamento_rodadas')
      .update({ concluida_em: new Date().toISOString(), erro }).eq('id', rodada.id)
    await avisar(admin, 'Lembrete de lançamento não saiu', erro)
  }
}

// ─── Teste: as quatro versões para quem clicou ───────────────────────────────
async function testar(req: Request, admin: Admin, chave: string): Promise<Response> {
  const json = jsonPara(req)
  const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
  const { data: { user } } = await admin.auth.getUser(token)
  if (!user?.email) return json({ error: 'Entre na plataforma de novo para receber o teste.' }, 401)
  const { data: perfil } = await admin.from('profiles').select('nome, role, is_admin').eq('id', user.id).maybeSingle()
  if (perfil?.is_admin !== true && perfil?.role !== 'admin' && perfil?.role !== 'coordenacao') {
    return json({ error: 'Só a coordenação recebe o teste.' }, 403)
  }

  const primeiroNome = (perfil?.nome ?? '').split(' ')[0] || 'Professor(a)'
  const versoes: [Tipo, boolean][] = [['segunda', false], ['quarta', false], ['quarta', true], ['sexta', false]]
  for (const [tipo, trancada] of versoes) {
    const erro = await mandar(
      chave, { email: user.email, nome: primeiroNome }, `[TESTE] ${assunto(tipo, trancada, 14)}`,
      montarHtml({ tipo, trancada, primeiroNome, aulas: 14, coordenador: perfil?.nome ?? null, siteUrl: SITE_URL }),
      perfil?.nome ?? null,
    )
    if (erro) {
      console.error('[lembrete-lancamento] teste:', erro)
      return json({ error: 'O serviço de e-mail recusou o teste. Tente de novo em instantes.' }, 502)
    }
  }
  return json({ enviados: versoes.length, para: user.email })
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return preflight(req)
  const json = jsonPara(req)
  if (req.method !== 'POST') return json({ error: 'Método não permitido.' }, 405)

  const chave = Deno.env.get('BREVO_API_KEY')
  if (!chave) return json({ error: 'BREVO_API_KEY ausente.' }, 503)
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)

  let body: Record<string, unknown> = {}
  try { body = await req.json() } catch { /* o cron manda {} */ }
  if (body.teste === true) return testar(req, admin, chave)

  // A chave pública do site também passa no verify_jwt; sem esta trava, qualquer
  // um disparava a rodada.
  if (papelDoToken(req) !== 'service_role') return json({ error: 'Não autorizado.' }, 401)

  const dia  = hojeSP()
  const tipo = tipoDoDia(dia)
  if (!tipo) return json({ pulou: 'hoje não é dia de lembrete' })
  const { data: cfg, error } = await admin.from('lembrete_lancamento_config').select('modo, limite').single()
  if (error) return json({ error: error.message }, 500)
  if (cfg.modo === 'desligado') return json({ pulou: 'desligado' })

  const trabalho = rodar(admin, chave, dia, tipo, cfg as Config)
    .catch(e => console.error('[lembrete-lancamento] erro:', e instanceof Error ? e.message : e))
  if (typeof EdgeRuntime !== 'undefined') EdgeRuntime.waitUntil(trabalho)
  else await trabalho
  return json({ iniciado: true, tipo, modo: cfg.modo }, 202)
})
