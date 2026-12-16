// ─────────────────────────────────────────────────────────────────────────────
// Edge Function: enviar-email-massa
//
// Dispara e-mails (Brevo) para uma seleção de professores — a partir da página
// /emails (Disparo de E-mails). O corpo de cada mensagem já vem montado pelo
// client (convocação padrão OU texto personalizado com tokens já resolvidos),
// exatamente como o enviar-convite-email faz para um contato só.
//
// Contrato:
//   POST /functions/v1/enviar-email-massa
//   Body: {
//     assunto: string,
//     tipo: 'convocacao' | 'personalizado',
//     remetente_nome?: string,
//     mensagens: { professor_id: uuid, corpo: string }[]
//   }
//   Retorna: { lote_id, total, enviados, falhas, sem_email, inativos, em_carencia, resultados: [...] }
//
// Segurança:
//   - verify_jwt = true (padrão) → só usuário logado chega aqui.
//   - Confere o cargo do chamador (admin/coordenacao/líder).
//   - O e-mail de destino NUNCA vem do client: é resolvido no servidor a partir
//     do professor_id → professores.email (mesmo campo do send-reminders).
//
// Quem não pode receber (email_trava, migrations 20260787 e 20260813): quem
// teve reunião nos últimos 30 dias ou recebeu e-mail nos últimos 15 fica de
// fora, nos dois modos — "Personalizada" também é convite na prática. A tela já
// não deixa selecionar, mas quem decide é este passo.
//
// Quem ainda está no Welcome Path também fica de fora (wp_trilha_aberta,
// migration 20260819): a reunião com a coordenação só abre quando ele conclui, e
// o convite levaria para um /agendar fechado. Volta como 'carencia' com
// motivo 'trilha' — assim a aba aberta com o JS antigo já sabe mostrar.
//
// Secrets: BREVO_API_KEY, BREVO_FROM_EMAIL, BREVO_FROM_NAME (mesmos das outras fns)
// ─────────────────────────────────────────────────────────────────────────────

import { serve }        from 'https://deno.land/std@0.208.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const CORS = {
  'Access-Control-Allow-Origin':  '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

// Trava de segurança por disparo, alinhada ao limite diário auto-imposto de 200
// e-mails/dia (a cota real é conferida pela function email-quota-hoje). Acima disto
// é quase certo engano — e nunca caberia num dia só.
const MAX_DESTINATARIOS = 200

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
}

// ─── WhatsApp → HTML (idêntico ao enviar-convite-email) ──────────────────────
function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function corpoParaHtml(texto: string): string {
  let s = escapeHtml(texto)
  s = s.replace(/\*([^*\n]+)\*/g, '<strong>$1</strong>')
  s = s.replace(
    /(https?:\/\/[^\s<]+)/g,
    '<a href="$1" style="color:#2563EB;text-decoration:underline;word-break:break-all;">$1</a>',
  )
  s = s.replace(/\n/g, '<br>')
  return s
}

function buildHtml(corpoHtml: string, coordNome: string): string {
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0">
    <tr><td align="center" style="padding:40px 16px;">
      <table width="560" cellpadding="0" cellspacing="0"
             style="background:#fff;border-radius:12px;overflow:hidden;border:1px solid #e4e4e7;">
        <tr>
          <td style="background:#1e293b;padding:28px 32px;">
            <p style="margin:0;font-size:13px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;color:#94a3b8;">
              King Of Languages
            </p>
            <h1 style="margin:8px 0 0;font-size:22px;font-weight:700;color:#f8fafc;">
              Reunião de acompanhamento!
            </h1>
          </td>
        </tr>
        <tr>
          <td style="padding:32px;font-size:15px;color:#1e293b;line-height:1.65;">
            ${corpoHtml}
          </td>
        </tr>
        <tr>
          <td style="background:#f8fafc;border-top:1px solid #e4e4e7;padding:16px 32px;">
            <p style="margin:0;font-size:12px;color:#94a3b8;text-align:center;">
              Enviado por ${escapeHtml(coordNome)} · © ${new Date().getFullYear()} King Of Languages
            </p>
          </td>
        </tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`
}

// ─── Tipos do body ────────────────────────────────────────────────────────────
interface MensagemAlvo { professor_id: string; corpo: string }

interface ResultadoDisparo {
  professor_id: string
  nome: string
  email: string | null
  status: 'enviado' | 'falha' | 'sem_email' | 'inativo' | 'carencia'
  erro?: string | null
  /** Só em 'carencia': dia (YYYY-MM-DD) em que volta a poder receber. */
  libera_em?: string
  /** Só em 'carencia': 'trilha' = ainda no Welcome Path, sem data para liberar. */
  motivo?: 'trilha'
}

/** Hoje + n dias, em São Paulo (YYYY-MM-DD) — mesma conta do email_trava(). */
function diaMais(n: number): string {
  const hoje = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' })
  const d = new Date(`${hoje}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}
const CARENCIA_DIAS = 15   // espelha email_trava() — só p/ o caso "mesmo e-mail no mesmo lote"

/** Quem ainda recebe e-mail da coordenação. Fora daqui (hoje só 'desligado') o
 *  vínculo com a escola acabou — mandar convocação é constrangedor pra pessoa e
 *  queima quota. Ver a trava no passo 3. */
const STATUS_QUE_RECEBEM = new Set(['ativo', 'pausa'])

/** Quem é avisado no sino a cada disparo em massa (pentest 05/10/2026, item 13):
 *  João Marcos Duarte e Igor Hebling Sallowicz — decisão do João em 07/10. Só
 *  este disparo; convite 1-a-1 e lembrete de reunião não avisam. */
const AVISAR_DISPARO = [
  'a7c2aa59-aa92-46a4-abdd-2bf8984b1091', // João Marcos Duarte
  '50dde148-99d3-4448-aaa0-1e0367ea2ae9', // Igor Hebling Sallowicz
]

// ─── Servidor ─────────────────────────────────────────────────────────────────

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST')    return json({ error: 'Método não permitido.' }, 405)

  const url        = Deno.env.get('SUPABASE_URL')!
  const anonKey    = Deno.env.get('SUPABASE_ANON_KEY')!
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!

  // ── 1. Quem está chamando? (coordenação/admin/líder) ─────────────────────────
  // Antes de tudo: nem a validação do corpo responde a anônimo.
  const authHeader = req.headers.get('Authorization') ?? ''
  const userClient = createClient(url, anonKey, { global: { headers: { Authorization: authHeader } } })
  const { data: { user }, error: userErr } = await userClient.auth.getUser()
  if (userErr || !user) return json({ error: 'Não autenticado.' }, 401)

  const { data: perfil } = await userClient
    .from('profiles')
    .select('role, is_admin, is_lider')
    .eq('id', user.id)
    .maybeSingle()

  const podeEnviar = perfil?.role === 'admin' || perfil?.role === 'coordenacao'
    || perfil?.is_admin === true || perfil?.is_lider === true
  if (!podeEnviar) return json({ error: 'Sem permissão para disparar e-mails.' }, 403)

  // ── 2. Body ──────────────────────────────────────────────────────────────────
  let body: { assunto?: unknown; tipo?: unknown; remetente_nome?: unknown; mensagens?: unknown }
  try { body = await req.json() } catch { return json({ error: 'JSON inválido.' }, 400) }

  const assunto = typeof body.assunto === 'string' && body.assunto.trim()
    ? body.assunto.trim() : 'Reunião de acompanhamento — King'
  const tipo = body.tipo === 'personalizado' ? 'personalizado' : 'convocacao'
  const remetente = typeof body.remetente_nome === 'string' && body.remetente_nome.trim()
    ? body.remetente_nome.trim() : 'Coordenação'

  const mensagensRaw = Array.isArray(body.mensagens) ? body.mensagens : []
  // Sanitiza + dedup por professor (última mensagem vence).
  const porProfessor = new Map<string, string>()
  for (const m of mensagensRaw as MensagemAlvo[]) {
    if (m && typeof m.professor_id === 'string' && typeof m.corpo === 'string' && m.corpo.trim()) {
      porProfessor.set(m.professor_id, m.corpo)
    }
  }
  const mensagens = [...porProfessor.entries()].map(([professor_id, corpo]) => ({ professor_id, corpo }))

  if (mensagens.length === 0) return json({ error: 'Nenhum destinatário válido.' }, 400)
  if (mensagens.length > MAX_DESTINATARIOS) {
    return json({ error: `Máximo de ${MAX_DESTINATARIOS} destinatários por disparo.` }, 422)
  }

  // ── 3. Resolve nomes + e-mails no servidor (nunca confia no client) ──────────
  const admin = createClient(url, serviceKey)
  const ids = mensagens.map(m => m.professor_id)
  const { data: profs, error: profErr } = await admin
    .from('professores')
    .select('id, nome, email, status')
    .in('id', ids)
  if (profErr) {
    console.error('[enviar-email-massa] erro ao ler professores:', profErr.message)
    return json({ error: 'Erro ao localizar os professores.' }, 500)
  }
  const profPor = new Map<string, { nome: string | null; email: string | null; status: string | null }>()
  for (const p of profs ?? []) profPor.set(p.id as string, {
    nome: p.nome as string | null,
    email: p.email as string | null,
    status: p.status as string | null,
  })

  // ── 3b. Carência: reunião nos últimos 30 dias ou e-mail nos últimos 15 ───────
  // Falha fechada: sem saber quem está em carência, não manda nada — mandar
  // "no escuro" é exatamente o flood que a trava existe para evitar.
  const { data: carencia, error: carErr } = await admin.rpc('email_trava', { p_professor_ids: ids })
  if (carErr) {
    console.error('[enviar-email-massa] erro ao conferir carência:', carErr.message)
    return json({ error: 'Não consegui conferir quem pode receber e-mail agora — nada foi enviado. Tente de novo.' }, 503)
  }
  const liberaPor = new Map<string, string>()
  for (const c of (carencia ?? []) as { professor_id: string; libera_em: string }[]) {
    liberaPor.set(c.professor_id, c.libera_em)
  }

  // ── 3c. Ainda na trilha: não recebe convite até concluir (falha fechada) ─────
  const { data: trilha, error: triErr } = await admin.rpc('wp_trilha_aberta', { p_professor_ids: ids })
  if (triErr) {
    console.error('[enviar-email-massa] erro ao conferir a trilha:', triErr.message)
    return json({ error: 'Não consegui conferir quem ainda está na trilha — nada foi enviado. Tente de novo.' }, 503)
  }
  const naTrilha = new Set(((trilha ?? []) as { professor_id: string }[]).map(t => t.professor_id))

  // ── 4. Envio via Brevo (sequencial) ──────────────────────────────────────────
  const brevoKey = Deno.env.get('BREVO_API_KEY')
  if (!brevoKey) return json({ error: 'Envio de e-mail não configurado (BREVO_API_KEY ausente).' }, 503)

  const fromEmail = Deno.env.get('BREVO_FROM_EMAIL') ?? 'coordenacaoking.agenda@gmail.com'
  const fromName  = Deno.env.get('BREVO_FROM_NAME')  ?? 'KOL - King Of Languages'

  const loteId = crypto.randomUUID()
  const resultados: ResultadoDisparo[] = []
  const logRows: Record<string, unknown>[] = []
  // Dois cadastros com o mesmo endereço são a mesma caixa de entrada: o segundo
  // deste lote entra em carência como se o e-mail tivesse saído agora.
  const enderecosDoLote = new Set<string>()

  for (const m of mensagens) {
    const prof  = profPor.get(m.professor_id)
    const nome  = prof?.nome ?? 'Professor(a)'
    const email = prof?.email?.trim() ?? ''

    // Trava de desligado. A tela já filtra a lista por status, mas o status pode
    // mudar entre carregar a tela e clicar em enviar — e o único ponto que sabe
    // o status NA HORA DO ENVIO é este aqui. Sem log em email_disparos: nada foi
    // enviado, e a linha contaria contra a quota do dia.
    if (!prof || !STATUS_QUE_RECEBEM.has(prof.status ?? '')) {
      console.log(`[enviar-email-massa] ⊘ ${nome}: status '${prof?.status ?? 'inexistente'}' — não recebe e-mail`)
      resultados.push({ professor_id: m.professor_id, nome, email: email || null, status: 'inativo' })
      continue
    }

    if (!email) {
      resultados.push({ professor_id: m.professor_id, nome, email: null, status: 'sem_email' })
      continue
    }

    // Na trilha vem antes da carência: é o que segura até ele concluir.
    if (naTrilha.has(m.professor_id)) {
      console.log(`[enviar-email-massa] ⏸ ${nome}: ainda na trilha`)
      resultados.push({ professor_id: m.professor_id, nome, email, status: 'carencia', motivo: 'trilha' })
      continue
    }

    // Carência. Sem log: nada foi enviado.
    const liberaEm = liberaPor.get(m.professor_id)
      ?? (enderecosDoLote.has(email.toLowerCase()) ? diaMais(CARENCIA_DIAS) : undefined)
    if (liberaEm) {
      console.log(`[enviar-email-massa] ⏸ ${nome}: em carência até ${liberaEm}`)
      resultados.push({ professor_id: m.professor_id, nome, email, status: 'carencia', libera_em: liberaEm })
      continue
    }

    let status: ResultadoDisparo['status'] = 'enviado'
    let erro: string | null = null
    try {
      const res = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: { 'api-key': brevoKey, 'Content-Type': 'application/json', 'Accept': 'application/json' },
        body: JSON.stringify({
          sender:      { name: `${remetente} · King`, email: fromEmail },
          to:          [{ email, name: nome }],
          replyTo:     { email: fromEmail, name: fromName },
          subject:     assunto,
          htmlContent: buildHtml(corpoParaHtml(m.corpo), remetente),
        }),
      })
      if (!res.ok) {
        status = 'falha'
        erro = (await res.text()).slice(0, 500)
        console.error(`[enviar-email-massa] ✗ ${email}:`, erro)
      } else {
        console.log(`[enviar-email-massa] ✓ ${email} (${nome})`)
      }
    } catch (e) {
      status = 'falha'
      erro = e instanceof Error ? e.message : 'erro de rede'
      console.error(`[enviar-email-massa] ✗ ${email}:`, erro)
    }

    if (status === 'enviado') enderecosDoLote.add(email.toLowerCase())
    resultados.push({ professor_id: m.professor_id, nome, email, status, erro })
    logRows.push({
      professor_id: m.professor_id,
      email,
      assunto,
      corpo: m.corpo,
      tipo,
      origem: 'disparo',
      sucesso: status === 'enviado',
      erro,
      enviado_por: user.id,
      lote_id: loteId,
    })
  }

  // ── 5. Auditoria (best-effort — nunca derruba a resposta) ────────────────────
  if (logRows.length > 0) {
    const { error: logErr } = await admin.from('email_disparos').insert(logRows)
    if (logErr) console.error('[enviar-email-massa] falhou ao gravar auditoria:', logErr.message)
  }

  // ── 6. Mensagens do dia: quem acabou de receber convite está contatado ───────
  // Sem isto, a linha do professor na lista de qualquer coordenador ficava
  // pendente com o e-mail travado pela carência — em 25/09 um disparo às 11h
  // pegou os 20 da lista do Caio, e para ele virou "erro no envio".
  // `data` segue o CURRENT_DATE do banco (UTC), como na geração da lista.
  const convidados = resultados.filter(r => r.status === 'enviado').map(r => r.professor_id)
  if (convidados.length > 0) {
    const { error: cdErr } = await admin
      .from('contatos_diarios')
      .update({ enviado: true, enviado_em: new Date().toISOString() })
      .eq('data', new Date().toISOString().slice(0, 10))
      .eq('enviado', false)
      .in('professor_id', convidados)
    if (cdErr) console.error('[enviar-email-massa] falhou ao marcar as Mensagens do dia:', cdErr.message)
  }

  const enviados  = resultados.filter(r => r.status === 'enviado').length
  const falhas    = resultados.filter(r => r.status === 'falha').length
  const semEmail  = resultados.filter(r => r.status === 'sem_email').length
  const inativos  = resultados.filter(r => r.status === 'inativo').length
  const emCarencia = resultados.filter(r => r.status === 'carencia').length

  // ── 7. Aviso no sino (best-effort) ──────────────────────────────────────────
  // Disparo que saiu de verdade avisa quem cuida da conta de e-mail — sem isso
  // um disparo indevido só aparecia quando alguém reclamava.
  if (enviados > 0) {
    const { data: quem } = await admin.from('profiles').select('nome').eq('id', user.id).maybeSingle()
    const hora = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' })
    const { error: notErr } = await admin.from('notificacoes').insert(AVISAR_DISPARO.map(id => ({
      user_id: id,
      tipo:    'email_disparo_massa',
      titulo:  `Disparo de e-mail: ${enviados} enviado${enviados > 1 ? 's' : ''}`,
      corpo:   `${quem?.nome ?? 'Alguém'} às ${hora} · "${assunto.slice(0, 80)}"`
        + (falhas ? ` · ${falhas} falha${falhas > 1 ? 's' : ''}` : ''),
      link:    '/acompanhamento',
    })))
    if (notErr) console.error('[enviar-email-massa] falhou ao avisar no sino:', notErr.message)
  }

  console.log(`[enviar-email-massa] lote ${loteId}: ${enviados} enviados, ${falhas} falhas, ${semEmail} sem e-mail, ${inativos} inativos, ${emCarencia} em carência`)
  return json({ lote_id: loteId, total: resultados.length, enviados, falhas, sem_email: semEmail, inativos, em_carencia: emCarencia, resultados })
})
