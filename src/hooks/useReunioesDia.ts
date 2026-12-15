import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { buscarTudo } from '@/lib/buscarTudo'
import { useAuth } from '@/contexts/AuthContext'

// ─── Types ────────────────────────────────────────────────────────────────────

export type ParticipanteCard = {
  id: string
  status: 'pendente' | 'realizada' | 'cancelada'
  numero: number | null
  observacao: string | null
  professor: {
    id: string
    nome: string
    data_inicio: string | null
    grupo_id: string | null
    monitoramento: boolean
    score_atual: number | null
    score_faixa: string | null
  } | null
}

/** Reunião oficial de acompanhamento × encontro extra só pra tirar dúvida.
 *  A de dúvida não zera a cadência do portal, não conta na meta do dia e não
 *  tira o professor das sugestões — "não implica em nada" (ver 20260770). */
export type NaturezaReuniao = 'acompanhamento' | 'duvida'

export type ReuniaoCard = {
  id: string
  data: string
  titulo: string | null
  meet_link: string | null
  professor_email: string | null
  status: string
  notas: string | null
  tipo_reuniao: 'professor' | 'interna' | 'grupo'
  natureza: NaturezaReuniao
  pauta: string | null
  participantes_emails: string[]
  participantes: ParticipanteCard[]
}

/** True quando a reunião é de grupo (várias participações de professores num
 *  mesmo horário de agenda). Confia no tipo_reuniao='grupo', mas cai para a
 *  heurística de 2+ participantes enquanto a migration Fase A não roda. */
export function isReuniaoGrupo(r: ReuniaoCard): boolean {
  if (r.tipo_reuniao === 'grupo')   return true
  if (r.tipo_reuniao === 'interna') return false
  return r.participantes.length > 1
}

/** Corte do "pendente de lançamento": só conta reunião de 1º/08/2026 em diante.
 *
 *  Decisão da coordenação (2026-09-21). Antes disso havia ~1.445 reuniões sem
 *  lançamento (1.375 participações + internas + sem vínculo), quase todas de
 *  abril a junho, vindas da importação do Google Agenda antes de a plataforma
 *  estar em uso — nunca seriam lançadas e afogavam a aba de pendentes. Elas
 *  continuam no banco como estão (marcar "cancelada" diria que não
 *  aconteceram); só deixam de contar. Na agenda aparecem como "Não lançada". */
export const LANCAMENTO_CONTA_DESDE = new Date(2026, 7, 1)

/** Passou da data e ainda não foi lançada — sem olhar o corte. */
function semLancamento(r: ReuniaoCard, agora: Date): boolean {
  if (new Date(r.data) >= agora) return false
  if (r.tipo_reuniao === 'interna') return r.status !== 'concluida' && r.status !== 'cancelada'
  const parts = r.participantes
  if (parts.length === 0) return r.status !== 'concluida'
  return parts.some(p => p.status === 'pendente')
}

/** Fonte única de "pendente de lançamento": a reunião já passou da data e ainda
 *  não foi lançada — interna não concluída/cancelada, ou 1:1/grupo com algum
 *  participante ainda `pendente` (inclui reunião sem vínculo, que também precisa
 *  de tratamento) — E é de LANCAMENTO_CONTA_DESDE em diante. É o mesmo critério
 *  do status visual "atrasada". */
export function isPendenteLancamento(r: ReuniaoCard, agora: Date = new Date()): boolean {
  if (new Date(r.data) < LANCAMENTO_CONTA_DESDE) return false
  return semLancamento(r, agora)
}

/** Ficou sem lançamento, mas é anterior ao corte: não conta como pendente. */
export function isNaoLancadaAntesDoCorte(r: ReuniaoCard, agora: Date = new Date()): boolean {
  return new Date(r.data) < LANCAMENTO_CONTA_DESDE && semLancamento(r, agora)
}

/** Encontro extra a pedido do professor — não conta como acompanhamento. */
export function ehReuniaoDeDuvida(r: Pick<ReuniaoCard, 'natureza' | 'tipo_reuniao'>): boolean {
  return r.tipo_reuniao === 'professor' && r.natureza === 'duvida'
}

/** Status visual de uma reunião (a agenda do KTM e a tela Hoje do Hub). */
export type EventoStatus = 'realizada' | 'a_fazer' | 'atrasada' | 'nao_lancada' | 'cancelada'

/** Status de uma reunião a partir dos participantes (professor) ou de reunioes.status (interna) + data. */
export function statusReuniao(r: ReuniaoCard): EventoStatus {
  // "Atrasada" (= pendente de lançamento) tem uma fonte única de verdade, para
  // a aba de pendências e o status visual nunca divergirem.
  if (isPendenteLancamento(r)) return 'atrasada'
  // Antes do corte de lançamento: não é "atrasada" nem "a fazer".
  if (isNaoLancadaAntesDoCorte(r)) return 'nao_lancada'

  if (r.tipo_reuniao === 'interna') {
    if (r.status === 'cancelada') return 'cancelada'
    return r.status === 'concluida' ? 'realizada' : 'a_fazer'
  }

  const parts = r.participantes
  if (parts.length > 0) {
    if (parts.some(p => p.status === 'pendente'))  return 'a_fazer' // futura (se passasse, seria atrasada)
    if (parts.some(p => p.status === 'realizada')) return 'realizada'
    return 'cancelada' // todos cancelados
  }
  return r.status === 'concluida' ? 'realizada' : 'a_fazer'
}

/** Placar do dia contra a meta (agenda do KTM e tela Hoje do Hub).
 *  Interna não conta (a meta é de contato com professor) e reunião de dúvida
 *  também não — é o encontro extra que "não implica em nada". Reunião de grupo
 *  conta como UMA — é um horário da agenda, por mais professores que caibam
 *  nele. Ocorrência de agenda sem reunião gerada conta pela hora: passou, foi.
 *  Horário aberto sem reserva (`prevista`) não é reunião marcada e não conta. */
export function placarDoDia(
  lista: ReuniaoCard[], todasOcorrencias: { data_hora: string; prevista?: boolean }[], agora: Date = new Date(),
) {
  const ocorrencias = todasOcorrencias.filter(o => !o.prevista)
  const comProfessor = lista.filter(r => r.tipo_reuniao !== 'interna' && !ehReuniaoDeDuvida(r))
  return {
    comProfessor,
    agendadas:  comProfessor.filter(r => statusReuniao(r) !== 'cancelada').length + ocorrencias.length,
    realizadas: comProfessor.filter(r => statusReuniao(r) === 'realizada').length
              + ocorrencias.filter(o => new Date(o.data_hora) < agora).length,
  }
}

export type ProfVinculo = { id: string; nome: string; data_inicio: string | null; email: string | null }

export type CandidatoVinculo = {
  professor: { id: string; nome: string }
  confianca: number
  motivo: 'email' | 'nome'
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

export function dayRange(date: Date) {
  const inicio = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0, 0)
  const fim    = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 23, 59, 59, 999)
  return { inicio: inicio.toISOString(), fim: fim.toISOString() }
}

function norm(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()
}

function emailLocal(email?: string | null): string {
  if (!email) return ''
  return email.split('@')[0].replace(/[0-9._-]+/g, ' ')
}

/**
 * Sugere professores para um evento sem vínculo.
 *  1. Match exato por e-mail → 100% de confiança. Duas fontes, só entre ativos
 *     (profs já vem filtrado por status='ativo'):
 *       a. professores.email  — e-mail canônico do cadastro/KMS (fonte primária)
 *       b. professor_emails    — e-mails adicionais aprendidos no vínculo manual
 *  2. Proximidade de nome (título + parte local do e-mail) → até 90%.
 */
export function sugerirVinculos(
  reuniao: { professor_email: string | null; titulo: string | null },
  profs: ProfVinculo[],
  emails: { professor_id: string; email: string }[],
): CandidatoVinculo[] {
  const email = reuniao.professor_email?.toLowerCase().trim()
  if (email) {
    // 1a. E-mail canônico do professor ativo (professores.email).
    const porCadastro = profs.find(p => p.email?.toLowerCase().trim() === email)
    if (porCadastro) return [{ professor: { id: porCadastro.id, nome: porCadastro.nome }, confianca: 100, motivo: 'email' }]
    // 1b. E-mail adicional aprendido (professor_emails), restrito aos ativos.
    const hit = emails.find(e => e.email.toLowerCase().trim() === email)
    if (hit) {
      const prof = profs.find(p => p.id === hit.professor_id)
      if (prof) return [{ professor: { id: prof.id, nome: prof.nome }, confianca: 100, motivo: 'email' }]
    }
  }

  const alvo = norm(`${reuniao.titulo ?? ''} ${emailLocal(email)}`)
  if (!alvo.trim()) return []

  return profs
    .map(p => {
      const tokens = norm(p.nome).split(' ').filter(t => t.length > 1 && !['de', 'da', 'do', 'dos', 'das', 'e'].includes(t))
      const hits = tokens.filter(t => alvo.includes(t)).length
      const confianca = tokens.length ? Math.round((hits / tokens.length) * 90) : 0
      return { professor: { id: p.id, nome: p.nome }, confianca, motivo: 'nome' as const }
    })
    .filter(c => c.confianca >= 40)
    .sort((a, b) => b.confianca - a.confianca)
    .slice(0, 4)
}

// ─── Queries ──────────────────────────────────────────────────────────────────

const REUNIOES_SELECT = `
  id, data, titulo, meet_link, professor_email, status, notas, tipo_reuniao, natureza, pauta, participantes_emails,
  horarios:agenda_horarios!reuniao_id (meet_link),
  participantes:reuniao_professores (
    id, status, numero, observacao,
    professor:professores (
      id, nome, data_inicio, grupo_id, monitoramento,
      professor_acompanhamento (score_atual, score_faixa)
    )
  )
`

// Formato cru vindo do PostgREST (professor_acompanhamento vem aninhado e pode
// ser objeto ou array de um item, dependendo da inferência da relação).
type AcompRaw = { score_atual: number | null; score_faixa: string | null }
type ProfRaw = {
  id: string; nome: string; data_inicio: string | null; grupo_id: string | null
  monitoramento: boolean
  professor_acompanhamento: AcompRaw | AcompRaw[] | null
}
type ParticipanteRaw = {
  id: string
  status: ParticipanteCard['status']
  numero: number | null
  observacao: string | null
  professor: ProfRaw | null
}
type ReuniaoRaw = {
  id: string; data: string; titulo: string | null; meet_link: string | null
  professor_email: string | null; status: string; notas: string | null
  tipo_reuniao: 'professor' | 'interna' | 'grupo'; pauta: string | null; participantes_emails: string[] | null
  /** Ausente enquanto a 20260770 não estiver aplicada — cai em 'acompanhamento'. */
  natureza: NaturezaReuniao | null
  /** Horário do portal que gerou a reunião em grupo (vazio nas demais). */
  horarios: { meet_link: string | null }[] | null
  participantes: ParticipanteRaw[] | null
}

function mapParticipante(p: ParticipanteRaw): ParticipanteCard {
  const prof = p.professor
  const acomp = Array.isArray(prof?.professor_acompanhamento)
    ? prof?.professor_acompanhamento[0]
    : prof?.professor_acompanhamento
  return {
    id: p.id,
    status: p.status,
    numero: p.numero,
    observacao: p.observacao,
    professor: prof
      ? {
          id: prof.id,
          nome: prof.nome,
          data_inicio: prof.data_inicio,
          grupo_id: prof.grupo_id,
          monitoramento: prof.monitoramento,
          score_atual: acomp?.score_atual ?? null,
          score_faixa: acomp?.score_faixa ?? null,
        }
      : null,
  }
}

async function fetchReunioes(coordId: string, inicio: string, fim: string): Promise<ReuniaoCard[]> {
  const data = await buscarTudo((de, ate) => supabase
    .from('reunioes')
    .select(REUNIOES_SELECT)
    .eq('coordenador_id', coordId)
    .gte('data', inicio)
    .lte('data', fim)
    .order('data')
    .order('id')
    .range(de, ate))
  return (data as unknown as ReuniaoRaw[]).map(r => ({
    id: r.id,
    data: r.data,
    titulo: r.titulo,
    // Reunião em grupo nasce sem meet_link (o criar_reuniao_grupo não copia): o
    // link é o do horário do portal — o mesmo que foi no e-mail de quem reservou.
    // Sem isso o card do grupo não tinha "Entrar", e o único link à vista era o
    // da regra, em Configurar agendas.
    meet_link: r.meet_link ?? r.horarios?.find(h => h.meet_link)?.meet_link ?? null,
    professor_email: r.professor_email,
    status: r.status,
    notas: r.notas,
    tipo_reuniao: r.tipo_reuniao,
    natureza: r.natureza ?? 'acompanhamento',
    pauta: r.pauta,
    participantes_emails: r.participantes_emails ?? [],
    participantes: (r.participantes ?? []).map(mapParticipante),
  }))
}

/** Reuniões num intervalo arbitrário (visões de semana/mês da agenda). */
export function useReunioesPeriodo(coordId: string | null, inicio: Date, fim: Date) {
  const chave = `${inicio.toISOString()}_${fim.toISOString()}`
  return useQuery({
    queryKey: ['reunioes-periodo', coordId, chave],
    enabled: !!coordId,
    queryFn: () => fetchReunioes(coordId!, inicio.toISOString(), fim.toISOString()),
    staleTime: 60 * 1000,
  })
}

/** Reuniões que já passaram e ainda não foram lançadas (aba "Pendentes de
 *  lançamento"). Busca uma janela para trás — `lookbackDias` é só um teto de
 *  segurança para não varrer a tabela inteira; a filtragem real é por
 *  isPendenteLancamento. */
export function useReunioesPendentes(coordId: string | null, lookbackDias = 180) {
  return useQuery({
    queryKey: ['reunioes-pendentes', coordId, lookbackDias],
    enabled: !!coordId,
    queryFn: async () => {
      const agora = new Date()
      const inicio = new Date(agora)
      inicio.setDate(inicio.getDate() - lookbackDias)
      // Nada antes do corte conta — não precisa nem buscar.
      if (inicio < LANCAMENTO_CONTA_DESDE) inicio.setTime(LANCAMENTO_CONTA_DESDE.getTime())
      const janela = await fetchReunioes(coordId!, inicio.toISOString(), agora.toISOString())
      return janela.filter(r => isPendenteLancamento(r, agora))
    },
    staleTime: 60 * 1000,
  })
}

/** Professores ativos + todos os e-mails conhecidos, para o matching/sugestões. */
export function useDadosVinculo() {
  return useQuery({
    queryKey: ['dados-vinculo'],
    queryFn: async () => {
      const [profs, emails] = await Promise.all([
        buscarTudo((de, ate) => supabase
          .from('professores').select('id, nome, data_inicio, email')
          .eq('status', 'ativo').order('nome').order('id').range(de, ate)),
        buscarTudo((de, ate) => supabase
          .from('professor_emails').select('professor_id, email').order('id').range(de, ate)),
      ])
      return {
        profs:  profs as ProfVinculo[],
        emails: emails as { professor_id: string; email: string }[],
      }
    },
    staleTime: 5 * 60 * 1000,
  })
}

// ─── Mutations ────────────────────────────────────────────────────────────────

/** Vincula um professor ao evento e, se houver um e-mail novo do Calendar, aprende-o. */
export function useVincularProfessor() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ reuniaoId, participanteId, professorId, emailParaAprender }: {
      reuniaoId: string
      participanteId: string | null
      professorId: string
      emailParaAprender?: string | null
    }) => {
      if (participanteId) {
        const { error } = await supabase
          .from('reuniao_professores')
          .update({ professor_id: professorId })
          .eq('id', participanteId)
        if (error) throw error
      } else {
        const { error } = await supabase
          .from('reuniao_professores')
          .insert({ reuniao_id: reuniaoId, professor_id: professorId, status: 'pendente' })
        if (error) throw error
      }

      // Aprendizado: salva o e-mail do Calendar como identificador do professor.
      if (emailParaAprender) {
        const { error } = await supabase
          .from('professor_emails')
          .insert({ professor_id: professorId, email: emailParaAprender, origem: 'calendar' })
        // Ignora conflito (e-mail já cadastrado) — qualquer outro erro propaga.
        if (error && !/duplicate|unique/i.test(error.message)) throw error
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['reunioes-dia'] })
      queryClient.invalidateQueries({ queryKey: ['reunioes-periodo'] })
      queryClient.invalidateQueries({ queryKey: ['dados-vinculo'] })
    },
  })
}

/** Desvincula o professor de uma participação — reseta status/numero/confirmação (pertenciam ao
 *  professor errado) e a linha volta a aparecer como "não vinculado", reabrindo sugestões + seleção manual. */
export function useDesvincularProfessor() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (participanteId: string) => {
      const { error } = await supabase
        .from('reuniao_professores')
        .update({
          professor_id:   null,
          status:         'pendente',
          numero:         null,
          confirmado_em:  null,
          confirmado_por: null,
        })
        .eq('id', participanteId)
      if (error) throw error
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['reunioes-dia'] })
      queryClient.invalidateQueries({ queryKey: ['reunioes-periodo'] })
    },
  })
}

/** Edita data/hora, título e/ou pauta da reunião (nível card, não a participação de um professor específico). */
export function useEditarReuniao() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, data, titulo, pauta }: {
      id: string; data?: string; titulo?: string | null; pauta?: string | null
    }) => {
      const patch: Record<string, unknown> = {}
      if (data !== undefined)   patch.data = data
      if (titulo !== undefined) patch.titulo = titulo?.trim() || null
      if (pauta !== undefined)  patch.pauta = pauta?.trim() || null
      const { error } = await supabase.from('reunioes').update(patch).eq('id', id)
      if (error) throw error
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['reunioes-dia'] })
      queryClient.invalidateQueries({ queryKey: ['reunioes-periodo'] })
    },
  })
}

/** Cria uma reunião manual na área do coordenador informado.
 *  - 'professor': vincula 1 professor. Merge — se já existir reunião com o mesmo
 *    professor no mesmo dia (mesma área), NÃO duplica: junta na existente.
 *  - 'interna': equipe/liderança, sem professor. */
export function useCriarReuniao() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (input: {
      tipo: 'professor' | 'interna'
      coordenadorId: string
      dataISO: string
      titulo?: string | null
      meetLink?: string | null
      professorId?: string | null
      professorEmail?: string | null
      pauta?: string | null
      participantesEmails?: string[]
      observacao?: string | null
    }): Promise<{ reuniaoId: string; merged: boolean }> => {
      const { tipo, coordenadorId, dataISO } = input

      if (tipo === 'professor') {
        if (!input.professorId) throw new Error('Selecione o professor.')

        // Merge: já existe reunião desse professor nesse dia, nessa área?
        const { inicio, fim } = dayRange(new Date(dataISO))
        const { data: doDia, error: errBusca } = await supabase
          .from('reunioes')
          .select('id, participantes:reuniao_professores (professor_id)')
          .eq('coordenador_id', coordenadorId)
          .gte('data', inicio)
          .lte('data', fim)
        if (errBusca) throw errBusca
        const existente = (doDia ?? []).find(r =>
          ((r.participantes ?? []) as { professor_id: string | null }[])
            .some(p => p.professor_id === input.professorId),
        )
        if (existente) return { reuniaoId: existente.id as string, merged: true }

        const { data: nova, error: errIns } = await supabase
          .from('reunioes')
          .insert({
            data:            dataISO,
            titulo:          input.titulo?.trim() || null,
            meet_link:       input.meetLink?.trim() || null,
            professor_email: input.professorEmail?.trim() || null,
            coordenador_id:  coordenadorId,
            tipo_reuniao:    'professor',
            status:          'pendente',
          })
          .select('id')
          .single()
        if (errIns) throw errIns

        const { error: errLink } = await supabase
          .from('reuniao_professores')
          .insert({
            reuniao_id:   nova.id,
            professor_id: input.professorId,
            status:       'pendente',
            observacao:   input.observacao?.trim() || null,
          })
        if (errLink) throw errLink

        return { reuniaoId: nova.id as string, merged: false }
      }

      // interna
      const { data: nova, error: errIns } = await supabase
        .from('reunioes')
        .insert({
          data:                 dataISO,
          titulo:               input.titulo?.trim() || null,
          pauta:                input.pauta?.trim() || null,
          meet_link:            input.meetLink?.trim() || null,
          coordenador_id:       coordenadorId,
          tipo_reuniao:         'interna',
          status:               'pendente',
          participantes_emails: input.participantesEmails ?? [],
        })
        .select('id')
        .single()
      if (errIns) throw errIns
      return { reuniaoId: nova.id as string, merged: false }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['reunioes-dia'] })
      queryClient.invalidateQueries({ queryKey: ['reunioes-periodo'] })
    },
  })
}

/** Confirma uma reunião interna (equipe/liderança, sem professor) como concluída ou cancelada + observação. */
export function useConfirmarReuniaoInterna() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, aconteceu, observacao }: {
      id: string; aconteceu: boolean; observacao?: string
    }) => {
      const { error } = await supabase
        .from('reunioes')
        .update({
          status: aconteceu ? 'concluida' : 'cancelada',
          notas:  observacao?.trim() || null,
        })
        .eq('id', id)
      if (error) throw error
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['reunioes-dia'] })
      queryClient.invalidateQueries({ queryKey: ['reunioes-periodo'] })
    },
  })
}

/** Perfis com e-mail conhecido — usado pra resolver nome a partir do e-mail dos
 *  participantes de uma reunião interna (participantes_emails). Considera tanto o
 *  e-mail de cadastro/login (profiles.email) quanto o alternativo (google_email). */
export function usePerfisPorEmail() {
  return useQuery({
    queryKey: ['perfis-por-email'],
    queryFn: async () => {
      const { data, error } = await supabase.from('profiles').select('id, nome, email, google_email')
      if (error) throw error
      const mapa = new Map<string, string>()
      for (const p of data ?? []) {
        if (p.email)        mapa.set(p.email.toLowerCase(), p.nome)
        if (p.google_email) mapa.set(p.google_email.toLowerCase(), p.nome)
      }
      return mapa
    },
    staleTime: 10 * 60 * 1000,
  })
}

/** Exclui a reunião inteira (cascata apaga os vínculos em reuniao_professores). */
export function useExcluirReuniao() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from('reunioes').delete().eq('id', id)
      if (error) throw error
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['reunioes-dia'] })
      queryClient.invalidateQueries({ queryKey: ['reunioes-periodo'] })
    },
  })
}

/** Confirma a participação (realizada/cancelada), com numeração automática do monitoramento.
 *
 *  Quando é a 1ª reunião do professor (numero === 1), o trigger
 *  `trg_assumir_professor_primeira_reuniao` move o professor para o grupo do
 *  coordenador que conduziu a reunião. Aqui só lemos o resultado (antes/depois)
 *  para conseguir avisar na tela quem assumiu — a regra em si vive no banco,
 *  porque a extensão e a confirmação em grupo passam pelo mesmo caminho. */
export function useConfirmarParticipacao() {
  const queryClient = useQueryClient()
  const { profile } = useAuth()
  return useMutation({
    mutationFn: async ({ participanteId, professorId, aconteceu, observacao, natureza = 'acompanhamento' }: {
      participanteId: string
      professorId: string | null
      aconteceu: boolean
      observacao?: string
      /** Reunião de dúvida não numera nem move a data da última reunião. */
      natureza?: NaturezaReuniao
    }) => {
      const ehDuvida = natureza === 'duvida'

      // Numeração de monitoramento: conta só as reuniões de ACOMPANHAMENTO já
      // realizadas. Traz as linhas em vez de usar count+head porque o filtro é
      // na tabela embutida (reunioes.natureza) — são poucas linhas por professor.
      let numero: number | null = null
      if (aconteceu && professorId && !ehDuvida) {
        const { data: anteriores } = await supabase
          .from('reuniao_professores')
          .select('id, reuniao:reunioes!inner(natureza)')
          .eq('professor_id', professorId)
          .eq('status', 'realizada')
        type Linha = { reuniao: { natureza: string | null } | { natureza: string | null }[] }
        const oficiais = ((anteriores ?? []) as unknown as Linha[]).filter(l => {
          const r = Array.isArray(l.reuniao) ? l.reuniao[0] : l.reuniao
          return (r?.natureza ?? 'acompanhamento') !== 'duvida'
        })
        numero = oficiais.length + 1
      }

      // 1ª reunião: guarda de quem era o professor antes, pra saber se mudou de mão.
      // Dúvida nunca é "a primeira" (o trigger da 20260770 também a ignora).
      const primeiraReuniao = numero === 1 && !!professorId && !ehDuvida
      let coordAntes: string | null = null
      if (primeiraReuniao) {
        const { data } = await supabase
          .from('professores')
          .select('coordenador_id')
          .eq('id', professorId!)
          .maybeSingle()
        coordAntes = data?.coordenador_id ?? null
      }

      const { error } = await supabase
        .from('reuniao_professores')
        .update({
          status:         aconteceu ? 'realizada' : 'cancelada',
          observacao:     observacao?.trim() || null,
          numero,
          confirmado_em:  new Date().toISOString(),
          confirmado_por: profile?.id ?? null,
        })
        .eq('id', participanteId)
      if (error) throw error

      // Atualiza a data da última reunião do professor. `data_ultima_reuniao` é a
      // data do ACOMPANHAMENTO — é ela que alimenta a cadência, as sugestões e o
      // "tempo sem reunião" do painel. Uma conversa de dúvida não a move.
      if (aconteceu && professorId && !ehDuvida) {
        await supabase
          .from('professores')
          .update({ data_ultima_reuniao: new Date().toISOString() })
          .eq('id', professorId)
      }

      // O trigger já rodou; se o professor trocou de coordenação, devolve o nome
      // de quem assumiu pra tela poder avisar.
      let assumidoPor: string | null = null
      if (primeiraReuniao) {
        const { data: depois } = await supabase
          .from('professores')
          .select('coordenador_id')
          .eq('id', professorId!)
          .maybeSingle()
        const coordDepois = depois?.coordenador_id ?? null
        if (coordDepois && coordDepois !== coordAntes) {
          // `perfis_publicos` e não `profiles`: a RLS de profiles só devolve a
          // própria linha (ver migration 20260742).
          const { data: perfil } = await supabase
            .from('perfis_publicos')
            .select('nome')
            .eq('id', coordDepois)
            .maybeSingle()
          assumidoPor = perfil?.nome ?? null
        }
      }

      return { assumidoPor }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['reunioes-dia'] })
      queryClient.invalidateQueries({ queryKey: ['reunioes-periodo'] })
      queryClient.invalidateQueries({ queryKey: ['professores'] })
    },
  })
}

/**
 * Marca (ou desmarca) uma reunião 1:1 como "só uma dúvida".
 *
 * É o coordenador quem decide, ao lançar: o portal não tem como saber a intenção
 * do professor, e a reunião chega da importação do Google Calendar sem nada que
 * a distinga. Reversível de propósito — errar a marcação é barato.
 */
export function useDefinirNaturezaReuniao() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, natureza }: { id: string; natureza: NaturezaReuniao }) => {
      const { error } = await supabase.from('reunioes').update({ natureza }).eq('id', id)
      if (error) throw error
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['reunioes-dia'] })
      queryClient.invalidateQueries({ queryKey: ['reunioes-periodo'] })
      queryClient.invalidateQueries({ queryKey: ['sugestoes-reuniao'] })
    },
  })
}

/** Confirma a presença de uma reunião de grupo de uma vez: presentes → realizada
 *  (com numeração de monitoramento), pendentes restantes → cancelada, observação
 *  comum em reunioes.notas. Usa a RPC confirmar_reuniao_grupo — a MESMA que a
 *  extensão chama, garantindo numeração consistente entre as duas superfícies. */
export function useConfirmarReuniaoGrupo() {
  const queryClient = useQueryClient()
  const { profile } = useAuth()
  return useMutation({
    mutationFn: async ({ reuniaoId, presentesIds, observacao }: {
      reuniaoId: string
      presentesIds: string[]
      observacao?: string
    }) => {
      const { error } = await supabase.rpc('confirmar_reuniao_grupo', {
        p_reuniao_id: reuniaoId,
        p_presentes: presentesIds,
        p_observacao: observacao?.trim() || null,
        p_confirmado_por: profile?.id ?? null,
      })
      if (error) throw error
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['reunioes-dia'] })
      queryClient.invalidateQueries({ queryKey: ['reunioes-periodo'] })
      queryClient.invalidateQueries({ queryKey: ['professores'] })
    },
  })
}
