import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { DURACAO_GRUPO_MIN, type Ocorrencia } from '@/lib/sugestaoAgenda'

export type OcorrenciaComLink = {
  id: string
  data_hora: string
  meet_link: string | null
  inscritos: number
}

/** A ocorrência que o card do horário descreve: a que está acontecendo agora ou,
 *  se nenhuma, a próxima. Existe mesmo sem ninguém inscrito — a linha em
 *  agenda_horarios só nasce na 1ª reserva, e sem ela o card não tinha data. */
export type ProximaOcorrencia = {
  data_hora: string
  inscritos: number
  em_andamento: boolean
}

export type RecorrenciaComReservas = {
  id: string
  dia_semana: number
  hora: string
  capacidade: number
  meet_link: string | null
  ativo: boolean
  /** Reservas confirmadas em todas as ocorrências que ainda não terminaram. */
  proximas_reservas: number
  proximas_ocorrencias: OcorrenciaComLink[]
  /** null só em horário pausado sem nenhuma ocorrência pela frente. */
  proxima: ProximaOcorrencia | null
}

const BR_OFFSET = '-03:00' // Brasil não observa horário de verão desde 2019.
const DURACAO_GRUPO_MS = DURACAO_GRUPO_MIN * 60_000
const SEMANA_MS = 7 * 86_400_000

/** Quantos dias à frente o professor consegue reservar. Espelha
 *  DIAS_JANELA_AGENDAMENTO do teacher-lookup — mudou lá, muda aqui. */
export const DIAS_JANELA_AGENDAMENTO = 7

/** Primeiro dia civil de Brasília, a partir do instante `ms`, que cai em `diaSemana`
 *  (meia-noite UTC daquele dia, só para carregar a data). */
function primeiroDiaSP(diaSemana: number, ms: number): Date {
  const base = new Date(`${new Date(ms - 3 * 3_600_000).toISOString().slice(0, 10)}T00:00:00Z`)
  base.setUTCDate(base.getUTCDate() + ((diaSemana - base.getUTCDay() + 7) % 7))
  return base
}

/** Instante (ms) da regra no dia civil `dia` de Brasília. */
function instanteNoDia(dia: Date, hora: string): number {
  return new Date(`${dia.toISOString().slice(0, 10)}T${hora.slice(0, 5)}:00${BR_OFFSET}`).getTime()
}

/** Início (ms) da 1ª ocorrência da regra que ainda não terminou — a de hoje conta
 *  até DURACAO_GRUPO_MIN depois do início, porque é quando o coordenador mais olha. */
function inicioProximaDaRegra(diaSemana: number, hora: string, agora: number): number {
  const inicio = instanteNoDia(primeiroDiaSP(diaSemana, agora), hora)
  return inicio + DURACAO_GRUPO_MS > agora ? inicio : inicio + SEMANA_MS
}

/** Instantes (ms) em que a regra acontece dentro de (desde, ate]. */
function instantesDaRegra(diaSemana: number, hora: string, desde: number, ate: number): number[] {
  const instantes: number[] = []
  for (let ms = instanteNoDia(primeiroDiaSP(diaSemana, desde), hora); ms <= ate; ms += SEMANA_MS) {
    if (ms > desde) instantes.push(ms)
  }
  return instantes
}

export type AgendaComRecorrencias = {
  id: string
  titulo: string
  descricao: string | null
  meet_link: string | null
  grupos_autorizados: string[] | null
  ativo: boolean
  created_at: string
  coordenador: { id: string; nome: string } | null
  recorrencias: RecorrenciaComReservas[]
}

/** Lista todas as agendas (coordenação/admin) com suas recorrências e reservas futuras. */
export function useAgendas() {
  return useQuery({
    queryKey: ['agendas'],
    queryFn: async (): Promise<AgendaComRecorrencias[]> => {
      const { data, error } = await supabase
        .from('agenda_reunioes')
        .select(`
          id, titulo, descricao, meet_link, grupos_autorizados, ativo, created_at,
          coordenador:profiles!coordenador_id (id, nome),
          recorrencias:agenda_recorrencias (
            id, dia_semana, hora, capacidade, meet_link, ativo,
            horarios:agenda_horarios (
              id, data_hora, meet_link,
              inscricoes:agenda_inscricoes (status)
            )
          )
        `)
        .order('created_at', { ascending: false })
      if (error) throw error

      const agora = Date.now()
      return (data ?? []).map((a: Record<string, unknown>) => ({
        ...a,
        recorrencias: (a.recorrencias as Record<string, unknown>[]).map(r => {
          const horarios = r.horarios as { id: string; data_hora: string; meet_link: string | null; inscricoes: { status: string }[] }[]
          // "Ainda não terminou", não "ainda não começou": com o corte no início,
          // a reunião sumia da conta no minuto em que começava e o card mostrava
          // 0 reservadas justo durante ela.
          const ocorrencias = horarios
            .filter(h => new Date(h.data_hora).getTime() + DURACAO_GRUPO_MS > agora)
            .sort((x, y) => x.data_hora.localeCompare(y.data_hora))
            .map(h => ({
              id: h.id,
              data_hora: h.data_hora,
              meet_link: h.meet_link,
              inscritos: h.inscricoes.filter(i => i.status === 'confirmada').length,
            }))
          const proximas_reservas = ocorrencias.reduce((soma, o) => soma + o.inscritos, 0)

          const ativo = r.ativo as boolean
          const primeira = ocorrencias[0]
          const daRegra = ativo ? inicioProximaDaRegra(r.dia_semana as number, r.hora as string, agora) : null
          let proxima: ProximaOcorrencia | null = null
          if (primeira && (daRegra === null || new Date(primeira.data_hora).getTime() <= daRegra)) {
            proxima = { data_hora: primeira.data_hora, inscritos: primeira.inscritos, em_andamento: false }
          } else if (daRegra !== null) {
            proxima = { data_hora: new Date(daRegra).toISOString(), inscritos: 0, em_andamento: false }
          }
          if (proxima) proxima.em_andamento = new Date(proxima.data_hora).getTime() <= agora

          return {
            id: r.id as string,
            dia_semana: r.dia_semana as number,
            hora: r.hora as string,
            capacidade: r.capacidade as number,
            meet_link: r.meet_link as string | null,
            ativo,
            proximas_reservas,
            proximas_ocorrencias: ocorrencias,
            proxima,
          }
        }),
      })) as AgendaComRecorrencias[]
    },
  })
}

/** meet_link é obrigatório: o coordenador informa o link fixo de cada horário
 *  recorrente e ele é reusado em todas as ocorrências. O sistema não gera links. */
export type NovaRecorrencia = { dia_semana: number; hora: string; capacidade: number; meet_link: string }

/** Cria uma agenda recorrente com suas regras de horário semanal. */
export function useCriarAgenda() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (input: {
      titulo: string
      descricao?: string | null
      coordenador_id?: string | null
      grupos_autorizados: string[] | null
      recorrencias: NovaRecorrencia[]
    }) => {
      const { data: agenda, error: e1 } = await supabase
        .from('agenda_reunioes')
        .insert({
          titulo: input.titulo,
          descricao: input.descricao?.trim() || null,
          coordenador_id: input.coordenador_id ?? null,
          grupos_autorizados: input.grupos_autorizados,
        })
        .select('id')
        .single()
      if (e1) throw e1

      if (input.recorrencias.length) {
        const { error: e2 } = await supabase.from('agenda_recorrencias').insert(
          input.recorrencias.map(r => ({
            agenda_id: agenda.id,
            dia_semana: r.dia_semana,
            hora: r.hora,
            capacidade: r.capacidade,
            meet_link: r.meet_link.trim(),
          })),
        )
        if (e2) throw e2
      }

      return { agendaId: agenda.id }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['agendas'] })
    },
  })
}

/** Adiciona uma nova regra de horário recorrente a uma agenda já existente. */
export function useAdicionarRecorrencia() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ agendaId, recorrencia }: { agendaId: string; recorrencia: NovaRecorrencia }) => {
      const { error } = await supabase.from('agenda_recorrencias').insert({
        agenda_id: agendaId,
        dia_semana: recorrencia.dia_semana,
        hora: recorrencia.hora,
        capacidade: recorrencia.capacidade,
        meet_link: recorrencia.meet_link.trim(),
      })
      if (error) throw error
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['agendas'] })
    },
  })
}

/** Edita dia/hora/capacidade/link de uma regra de horário recorrente.
 *
 *  O link novo vai para as ocorrências futuras SEM reserva. As que já têm
 *  professor inscrito ficam no link antigo: foi ele que chegou no e-mail de
 *  confirmação, e trocar aqui dividia a sala (professor num Meet, coordenador no
 *  outro). É a mesma regra do create-booking e da migration 20260747 — antes esta
 *  tela propagava para todas e desfazia as duas.
 *
 *  `trocar_nas_reservadas` é a saída para link antigo que parou de funcionar: troca
 *  em todas, e a coordenação avisa quem reservou (ninguém é avisado sozinho).
 *  Devolve quantas reuniões ficaram no link antigo e com quantos professores. */
export function useEditarRecorrencia() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (input: {
      id: string; dia_semana: number; hora: string; capacidade: number; meet_link: string
      trocar_nas_reservadas?: boolean
    }): Promise<{ mantidas: number; professores: number }> => {
      const meetLink = input.meet_link.trim()
      const { error } = await supabase
        .from('agenda_recorrencias')
        .update({
          dia_semana: input.dia_semana,
          hora: input.hora,
          capacidade: input.capacidade,
          meet_link: meetLink,
        })
        .eq('id', input.id)
      if (error) throw error

      const { data: futuras, error: e2 } = await supabase
        .from('agenda_horarios')
        .select('id, meet_link, inscricoes:agenda_inscricoes (status)')
        .eq('recorrencia_id', input.id)
        .gt('data_hora', new Date().toISOString())
      if (e2) throw e2

      const desatualizadas = ((futuras ?? []) as { id: string; meet_link: string | null; inscricoes: { status: string }[] }[])
        .filter(h => h.meet_link !== meetLink)
        .map(h => ({ id: h.id, reservas: h.inscricoes.filter(i => i.status === 'confirmada').length }))
      const manter = input.trocar_nas_reservadas ? [] : desatualizadas.filter(h => h.reservas > 0)
      const trocar = desatualizadas.filter(h => !manter.includes(h)).map(h => h.id)

      if (trocar.length) {
        const { error: propErr } = await supabase
          .from('agenda_horarios')
          .update({ meet_link: meetLink })
          .in('id', trocar)
        if (propErr) throw propErr
      }
      return { mantidas: manter.length, professores: manter.reduce((s, h) => s + h.reservas, 0) }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['agendas'] })
      queryClient.invalidateQueries({ queryKey: ['agenda-reunioes-periodo'] })
      queryClient.invalidateQueries({ queryKey: ['reunioes-periodo'] }) // "Entrar" do card de grupo
    },
  })
}

/** Pausa/reativa uma regra de horário recorrente (some/volta a aparecer em /agendar). */
export function useAlternarRecorrencia() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, ativo }: { id: string; ativo: boolean }) => {
      const { error } = await supabase.from('agenda_recorrencias').update({ ativo }).eq('id', id)
      if (error) throw error
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['agendas'] })
    },
  })
}

/** Exclui definitivamente uma regra de horário recorrente (e suas reservas futuras). */
export function useExcluirRecorrencia() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from('agenda_recorrencias').delete().eq('id', id)
      if (error) throw error
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['agendas'] })
    },
  })
}

/** Ativa/desativa uma agenda inteira (esconde/exibe todas as suas recorrências em /agendar). */
export function useAlternarAgenda() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, ativo }: { id: string; ativo: boolean }) => {
      const { error } = await supabase.from('agenda_reunioes').update({ ativo }).eq('id', id)
      if (error) throw error
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['agendas'] })
    },
  })
}

/** Edita coordenador/público autorizado de uma agenda. */
export function useEditarAgenda() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (input: { id: string; titulo: string; coordenador_id: string | null; grupos_autorizados: string[] | null }) => {
      const { error } = await supabase
        .from('agenda_reunioes')
        .update({
          titulo: input.titulo,
          coordenador_id: input.coordenador_id,
          grupos_autorizados: input.grupos_autorizados,
        })
        .eq('id', input.id)
      if (error) throw error
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['agendas'] })
    },
  })
}

/** Exclui definitivamente uma agenda (e todas as suas recorrências/reservas). */
export function useExcluirAgenda() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from('agenda_reunioes').delete().eq('id', id)
      if (error) throw error
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['agendas'] })
    },
  })
}

// ─── Reuniões de feedback (agendamento) do dia, para um coordenador ─────────

export type ParticipanteAgendaCard = {
  id: string; nome: string; score_atual: number | null
  /** Quando o professor reservou (agenda_inscricoes.created_at). */
  reservado_em: string
}

export type AgendaOcorrenciaCard = {
  id: string
  data_hora: string
  capacidade: number
  meet_link: string | null
  titulo: string
  /** Reunião de grupo (reunioes) gerada por este horário, se já houver. Quando
   *  preenchido, o card canônico é o de grupo — este é escondido para não duplicar. */
  reuniao_id: string | null
  participantes: ParticipanteAgendaCard[]
  /** Ocorrência aberta para reserva em que ninguém reservou ainda. Não existe no
   *  banco (a linha em agenda_horarios só nasce na 1ª reserva, no create-booking):
   *  é calculada pela regra, dentro da janela em que o professor consegue
   *  reservar. Sem ela o calendário não mostrava a reunião, e o coordenador não
   *  tinha onde ver "sexta 04/12 · 0 de 6". Não conta na meta do dia. */
  prevista: boolean
}

type RecorrenciaDaAgenda = {
  id: string
  dia_semana: number
  hora: string
  capacidade: number
  meet_link: string | null
  ativo: boolean
  agenda: { titulo: string; coordenador_id: string | null; ativo: boolean }
}

async function fetchAgendaOcorrencias(coordId: string, inicio: string, fim: string): Promise<AgendaOcorrenciaCard[]> {
  // Inclui agendas do próprio coordenador + agendas gerais (sem coordenador
  // específico) — antes ficavam de fora do calendário de todo mundo.
  const { data: recorrenciasRaw, error: e1 } = await supabase
    .from('agenda_recorrencias')
    .select('id, dia_semana, hora, capacidade, meet_link, ativo, agenda:agenda_reunioes!inner (titulo, coordenador_id, ativo)')
    .or(`coordenador_id.eq.${coordId},coordenador_id.is.null`, { foreignTable: 'agenda' })
  if (e1) throw e1

  const recorrencias = (recorrenciasRaw ?? []) as unknown as RecorrenciaDaAgenda[]
  const recorrenciaIds = recorrencias.map(r => r.id)
  if (!recorrenciaIds.length) return []

  const tituloPorRecorrencia = new Map(recorrencias.map(r => [r.id, r.agenda.titulo]))

  const { data: horarios, error: e2 } = await supabase
    .from('agenda_horarios')
    .select(`
      id, data_hora, capacidade, meet_link, recorrencia_id, reuniao_id,
      inscricoes:agenda_inscricoes (
        id, status, email_usado, created_at,
        professor:professores (nome, professor_acompanhamento (score_atual))
      )
    `)
    .in('recorrencia_id', recorrenciaIds)
    .gte('data_hora', inicio)
    .lte('data_hora', fim)
    .order('data_hora')
  if (e2) throw e2

  type AcompRaw = { score_atual: number | null }
  type InscricaoRaw = {
    id: string; status: string; email_usado: string; created_at: string
    professor: { nome: string; professor_acompanhamento: AcompRaw | AcompRaw[] | null } | null
  }

  const materializadas: AgendaOcorrenciaCard[] = (horarios ?? []).map(h => ({
    id: h.id,
    data_hora: h.data_hora,
    capacidade: h.capacidade,
    meet_link: h.meet_link,
    reuniao_id: (h.reuniao_id as string | null) ?? null,
    titulo: tituloPorRecorrencia.get(h.recorrencia_id as string) ?? 'Reunião em Grupo',
    participantes: (h.inscricoes as unknown as InscricaoRaw[])
      .filter(i => i.status === 'confirmada')
      .map(i => {
        const acomp = Array.isArray(i.professor?.professor_acompanhamento)
          ? i.professor?.professor_acompanhamento[0]
          : i.professor?.professor_acompanhamento
        return {
          id: i.id, nome: i.professor?.nome ?? i.email_usado, score_atual: acomp?.score_atual ?? null,
          reservado_em: i.created_at,
        }
      }),
    prevista: false,
  }))

  // Ocorrências abertas e ainda sem reserva: mesma janela do portal, (agora, agora
  // + DIAS_JANELA_AGENDAMENTO]. O que já começou não é mais reservável e, vazio,
  // não é reunião — fica de fora.
  const agora = Date.now()
  const desde = Math.max(agora, new Date(inicio).getTime() - 1)
  const ate = Math.min(agora + DIAS_JANELA_AGENDAMENTO * 86_400_000, new Date(fim).getTime())
  const jaExistem = new Set((horarios ?? []).map(h => `${h.recorrencia_id}|${new Date(h.data_hora).getTime()}`))
  const previstas: AgendaOcorrenciaCard[] = desde >= ate ? [] : recorrencias
    .filter(r => r.ativo && r.agenda.ativo)
    .flatMap(r => instantesDaRegra(r.dia_semana, r.hora, desde, ate)
      .filter(ms => !jaExistem.has(`${r.id}|${ms}`))
      .map(ms => ({
        id: `prevista:${r.id}:${ms}`,
        data_hora: new Date(ms).toISOString(),
        capacidade: r.capacidade,
        meet_link: r.meet_link,
        reuniao_id: null,
        titulo: r.agenda.titulo,
        participantes: [],
        prevista: true,
      })))

  return [...materializadas, ...previstas]
    .sort((a, b) => new Date(a.data_hora).getTime() - new Date(b.data_hora).getTime())
}

/** Reuniões de feedback num intervalo arbitrário (visões de semana/mês da agenda). */
export function useAgendaReunioesPeriodo(coordId: string | null, inicio: Date, fim: Date) {
  const chave = `${inicio.toISOString()}_${fim.toISOString()}`
  return useQuery({
    queryKey: ['agenda-reunioes-periodo', coordId, chave],
    enabled: !!coordId,
    queryFn: () => fetchAgendaOcorrencias(coordId!, inicio.toISOString(), fim.toISOString()),
    staleTime: 60 * 1000,
  })
}

// ─── Participação nas reuniões em grupo (base das sugestões de horário) ──────

/** Janela do histórico usado nas sugestões de dia/horário. */
export const DIAS_HISTORICO_PARTICIPACAO = 180

const fmtDiaHoraSP = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Sao_Paulo', weekday: 'short', hour: 'numeric', hourCycle: 'h23',
})
const DOW_EN: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }

/** Dia da semana e hora cheia de um instante, no horário de Brasília. */
function diaHoraSP(iso: string): { dia: number; hora: number } {
  const partes = fmtDiaHoraSP.formatToParts(new Date(iso))
  const wd = partes.find(p => p.type === 'weekday')?.value ?? 'Sun'
  const h = Number(partes.find(p => p.type === 'hour')?.value ?? 0)
  return { dia: DOW_EN[wd] ?? 0, hora: h }
}

/**
 * Cada horário de reunião em grupo que já passou (últimos
 * DIAS_HISTORICO_PARTICIPACAO dias), de todos os coordenadores, com inscritos e
 * presentes. Presente = participante com status 'realizada' na reunião gerada
 * pelo horário. Horário sem inscrito nenhum entra com 0/0 — também é dado.
 */
export function useParticipacaoAgendas() {
  return useQuery({
    queryKey: ['agendas-participacao'],
    staleTime: 5 * 60 * 1000,
    queryFn: async (): Promise<Ocorrencia[]> => {
      const agora = new Date()
      const desde = new Date(agora.getTime() - DIAS_HISTORICO_PARTICIPACAO * 86_400_000)
      const { data, error } = await supabase
        .from('agenda_horarios')
        .select(`
          id, data_hora, recorrencia_id,
          agenda:agenda_reunioes!agenda_id (coordenador_id),
          inscricoes:agenda_inscricoes (status),
          reuniao:reunioes!reuniao_id (
            participantes:reuniao_professores (status)
          )
        `)
        .eq('ativo', true)
        .gte('data_hora', desde.toISOString())
        .lt('data_hora', agora.toISOString())
        .order('data_hora')
        .limit(5000)
      if (error) throw error

      type Raw = {
        data_hora: string
        recorrencia_id: string | null
        agenda: { coordenador_id: string | null } | { coordenador_id: string | null }[] | null
        inscricoes: { status: string }[]
        reuniao: { participantes: { status: string }[] } | { participantes: { status: string }[] }[] | null
      }
      return ((data ?? []) as unknown as Raw[]).map(h => {
        const agenda = Array.isArray(h.agenda) ? h.agenda[0] : h.agenda
        const reuniao = Array.isArray(h.reuniao) ? h.reuniao[0] : h.reuniao
        return {
          ...diaHoraSP(h.data_hora),
          recorrenciaId: h.recorrencia_id,
          coordenadorId: agenda?.coordenador_id ?? null,
          inscritos: h.inscricoes.filter(i => i.status === 'confirmada').length,
          presentes: (reuniao?.participantes ?? []).filter(p => p.status === 'realizada').length,
        }
      })
    },
  })
}
