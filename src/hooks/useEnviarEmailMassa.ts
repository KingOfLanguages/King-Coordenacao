import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { buscarTudo } from '@/lib/buscarTudo'

// ─────────────────────────────────────────────────────────────────────────────
// Disparo de e-mails em massa (Edge Function enviar-email-massa).
//
// O client manda o corpo JÁ montado por professor (mesmo modelo do
// enviar-convite-email); o servidor resolve o e-mail de cada professor a partir
// de professores.email — o destino NUNCA vem do client — envia via Brevo e
// devolve o resultado por destinatário.
// ─────────────────────────────────────────────────────────────────────────────

// 'inativo' = a Edge Function barrou no envio porque o professor já não está
// ativo/pausado. A lista da tela só traz ativos, mas o status pode virar entre
// carregar a página e clicar em enviar — quem decide é o servidor.
// 'carencia' = teve reunião nos últimos 30 dias, recebeu e-mail nos últimos 15
// ou ainda está na trilha (ver useEmailCarencia).
export type StatusDisparo = 'enviado' | 'falha' | 'sem_email' | 'inativo' | 'carencia'

export interface MensagemAlvo {
  professor_id: string
  corpo: string
}

export interface ResultadoDisparo {
  professor_id: string
  nome: string
  email: string | null
  status: StatusDisparo
  erro?: string | null
  /** Só em 'carencia': dia (YYYY-MM-DD) em que volta a poder receber. */
  libera_em?: string
  /** Só em 'carencia': 'trilha' = ainda no Welcome Path, sem data para liberar. */
  motivo?: 'trilha'
}

export interface RespostaDisparo {
  lote_id: string
  total: number
  enviados: number
  falhas: number
  sem_email: number
  inativos: number
  em_carencia: number
  resultados: ResultadoDisparo[]
}

export interface ParamsDisparo {
  assunto: string
  tipo: 'convocacao' | 'personalizado'
  remetente_nome: string
  mensagens: MensagemAlvo[]
}

/** Extrai a mensagem de erro de uma Response embutida no error do functions.invoke. */
async function mensagemDeErro(error: unknown): Promise<string> {
  const base = error instanceof Error ? error.message : 'Falha no disparo.'
  const ctx = (error as { context?: Response }).context
  if (ctx && typeof ctx.json === 'function') {
    try {
      const body = await ctx.json()
      if (body?.error) return String(body.error)
    } catch { /* mantém base */ }
  }
  return base
}

export function useEnviarEmailMassa() {
  const queryClient = useQueryClient()
  return useMutation<RespostaDisparo, Error, ParamsDisparo>({
    mutationFn: async (params) => {
      const { data, error } = await supabase.functions.invoke('enviar-email-massa', { body: params })
      if (error) throw new Error(await mensagemDeErro(error))
      if (data?.error) throw new Error(String(data.error))
      return data as RespostaDisparo
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['email-disparos'] })
      queryClient.invalidateQueries({ queryKey: ['email-quota-hoje'] })
      queryClient.invalidateQueries({ queryKey: ['email-carencia'] })
      // O servidor marca como contatado quem estava nas Mensagens do dia.
      queryClient.invalidateQueries({ queryKey: ['contatos-dia'] })
    },
  })
}

// ─── Carência: 30 dias da reunião, 15 do último e-mail, trilha aberta ────────

/** Espelham a função email_trava() do banco (migrations 20260787 e 20260813) —
 *  aqui só para o texto da tela. Quem manda é o banco. */
export const CARENCIA_REUNIAO_DIAS = 30
export const CARENCIA_EMAIL_DIAS = 15

export interface CarenciaEmail {
  ultimo_envio: string | null     // ISO do último e-mail, se foi nos últimos 15 dias
  ultima_reuniao: string | null   // YYYY-MM-DD da última reunião, se foi nos últimos 30 dias
  libera_em: string | null        // YYYY-MM-DD — primeiro dia em que pode receber de novo; null na trilha
  motivo: 'reuniao' | 'email' | 'trilha'  // o que segura até libera_em (ou até concluir a trilha)
  trilha: { feitas: number; total: number } | null  // etapas, se ainda está no Welcome Path
}

/** Lê uma RPC inteira; se falhar, vazio. */
async function rpcTolerante<T>(nome: string): Promise<T[]> {
  try {
    return await buscarTudo((de, ate) => supabase.rpc(nome).order('professor_id').range(de, ate)) as T[]
  } catch {
    return []
  }
}

/** Professores que não podem receber e-mail agora, por professor_id.
 *  Tolerante: se a consulta falhar, volta vazio — as Edge Functions barram de
 *  qualquer jeito, a tela só deixa de avisar antes. */
export function useEmailCarencia(enabled = true) {
  return useQuery({
    queryKey: ['email-carencia'],
    enabled,
    queryFn: async (): Promise<Map<string, CarenciaEmail>> => {
      const [travas, trilhas] = await Promise.all([
        rpcTolerante<{ professor_id: string } & Omit<CarenciaEmail, 'trilha'>>('email_trava'),
        rpcTolerante<{ professor_id: string; etapas_feitas: number; etapas_total: number }>('wp_trilha_aberta'),
      ])
      const mapa = new Map<string, CarenciaEmail>(travas.map(c => [c.professor_id, {
        ultimo_envio: c.ultimo_envio, ultima_reuniao: c.ultima_reuniao,
        libera_em: c.libera_em, motivo: c.motivo, trilha: null,
      }]))
      // A trilha vence a data: mesmo passado o prazo do e-mail, só libera ao concluir.
      for (const t of trilhas) {
        const c = mapa.get(t.professor_id)
        mapa.set(t.professor_id, {
          ultimo_envio: c?.ultimo_envio ?? null, ultima_reuniao: c?.ultima_reuniao ?? null,
          libera_em: null, motivo: 'trilha', trilha: { feitas: t.etapas_feitas, total: t.etapas_total },
        })
      }
      return mapa
    },
    staleTime: 60_000,
  })
}

/** "21/09" — data curta, para os avisos de carência. */
export function diaMes(isoOuDia: string): string {
  // Dia puro (YYYY-MM-DD) vira meio-dia local para não escorregar de fuso.
  const d = isoOuDia.length === 10 ? new Date(`${isoOuDia}T12:00:00`) : new Date(isoOuDia)
  return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })
}

/** O motivo, curto: "reunião 20/10", "recebeu 21/10" ou "na trilha, 8 de 15". */
export function motivoCarencia(c: CarenciaEmail): string {
  if (c.trilha) return `na trilha, ${c.trilha.feitas} de ${c.trilha.total}`
  if (c.motivo === 'reuniao' && c.ultima_reuniao) return `reunião ${diaMes(c.ultima_reuniao)}`
  return c.ultimo_envio ? `recebeu ${diaMes(c.ultimo_envio)}` : 'reunião recente'
}

/** Texto único de "por que não dá para mandar e-mail" (tooltip e avisos). */
export function textoCarencia(c: CarenciaEmail): string {
  if (c.trilha) {
    return `Não pode receber e-mail: ainda está na trilha (${c.trilha.feitas} de ${c.trilha.total} etapas). A reunião e o convite liberam quando concluir.`
  }
  const porque = c.motivo === 'reuniao' && c.ultima_reuniao
    ? `teve reunião em ${diaMes(c.ultima_reuniao)} (regra dos ${CARENCIA_REUNIAO_DIAS} dias)`
    : c.ultimo_envio
      ? `recebeu um em ${diaMes(c.ultimo_envio)} (regra dos ${CARENCIA_EMAIL_DIAS} dias)`
      : 'teve reunião recente'
  return `Não pode receber e-mail: ${porque}.${c.libera_em ? ` Só volta a poder em ${diaMes(c.libera_em)}.` : ''}`
}

/** Dias corridos até poder receber de novo (0 = já hoje). */
export function diasParaLiberar(liberaEm: string): number {
  const hoje = new Date()
  hoje.setHours(12, 0, 0, 0)
  const alvo = new Date(`${liberaEm}T12:00:00`)
  return Math.max(0, Math.round((alvo.getTime() - hoje.getTime()) / 86_400_000))
}

/** "amanhã", "em 6 dias". */
export function quandoLibera(liberaEm: string): string {
  const n = diasParaLiberar(liberaEm)
  return n <= 0 ? 'hoje' : n === 1 ? 'amanhã' : `em ${n} dias`
}

/** "libera 12/01 (em 6 dias)" ou "libera ao concluir". */
export function liberaCarencia(c: CarenciaEmail): string {
  return c.libera_em ? `libera ${diaMes(c.libera_em)} (${quandoLibera(c.libera_em)})` : 'libera ao concluir'
}

/** A regra, numa frase — a mesma em todas as telas de envio. */
export const REGRA_CARENCIA =
  `Quem teve reunião nos últimos ${CARENCIA_REUNIAO_DIAS} dias ou recebeu e-mail da coordenação nos últimos ${CARENCIA_EMAIL_DIAS} não pode receber e-mail nenhum (convocação ou personalizada) até o prazo acabar. Quem ainda está na trilha também não, até concluir.`

// ─── Contador diário (limite auto-imposto de 200/dia) ────────────────────────

export interface QuotaHoje {
  usados: number | null      // e-mails já enviados hoje pela conta Brevo (todos os fluxos)
  limite: number             // limite diário auto-imposto (200)
  restantes: number | null   // limite − usados (null quando o Brevo não respondeu)
  data?: string
}

/** Quantos e-mails já saíram hoje e quantos ainda cabem (Edge Function
 *  email-quota-hoje). Visível a qualquer usuário logado. */
export function useEmailQuotaHoje() {
  return useQuery({
    queryKey: ['email-quota-hoje'],
    queryFn: async (): Promise<QuotaHoje> => {
      const { data, error } = await supabase.functions.invoke('email-quota-hoje', { body: {} })
      if (error || !data) return { usados: null, limite: 200, restantes: null }
      return data as QuotaHoje
    },
    staleTime: 60_000,
    refetchInterval: 120_000,   // mantém o contador vivo enquanto a página fica aberta
  })
}

// ─── Histórico (auditoria) ────────────────────────────────────────────────────

export interface DisparoRegistro {
  id: string
  professor_id: string | null
  email: string
  assunto: string
  tipo: string
  sucesso: boolean
  erro: string | null
  lote_id: string | null
  created_at: string
  professor: { nome: string } | { nome: string }[] | null
}

/** Últimos disparos do sistema de disparo (best-effort — vazio se a tabela ainda
 *  não subiu). Os convites 1-a-1 das Mensagens do dia ficam de fora. */
export function useHistoricoDisparos(limite = 50) {
  return useQuery({
    queryKey: ['email-disparos', limite],
    queryFn: async (): Promise<DisparoRegistro[]> => {
      const { data, error } = await supabase
        .from('email_disparos')
        .select('id, professor_id, email, assunto, tipo, sucesso, erro, lote_id, created_at, professor:professores(nome)')
        .eq('origem', 'disparo')
        .order('created_at', { ascending: false })
        .limit(limite)
      // Tabela ausente / sem permissão não deve derrubar a página — só some o painel.
      if (error) return []
      return (data ?? []) as unknown as DisparoRegistro[]
    },
    staleTime: 60_000,
  })
}
