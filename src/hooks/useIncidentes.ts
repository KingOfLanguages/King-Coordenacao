import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { buscarTudo } from '@/lib/buscarTudo'
import { useAuth } from '@/contexts/AuthContext'
import { MES_ANALISE_PROBLEM_TYPE } from '@/hooks/useMesAnalise'

const PROBLEM_TYPE_MES_ANALISE = MES_ANALISE_PROBLEM_TYPE
const BUCKET_INCIDENTES = 'incidentes'

/** Envia uma imagem pro bucket de incidentes e devolve a URL pública.
 *  Nome aleatório (uuid) evita colisão; o bucket é público pra renderização direta. */
export async function uploadImagemIncidente(file: File): Promise<string> {
  const ext = file.name.split('.').pop()?.toLowerCase().replace(/[^a-z0-9]/g, '') || 'png'
  const caminho = `${crypto.randomUUID()}.${ext}`
  const { error } = await supabase.storage
    .from(BUCKET_INCIDENTES)
    .upload(caminho, file, { cacheControl: '3600', contentType: file.type || undefined, upsert: false })
  if (error) throw error
  return supabase.storage.from(BUCKET_INCIDENTES).getPublicUrl(caminho).data.publicUrl
}

/** Roster de alunos ativos do professor (via KMS) — usado como sugestão de
 *  autocomplete no campo de aluno do incidente. Só primeiro nome (LGPD). */
export function useAlunosDoProfessor(professorId: string | null) {
  return useQuery({
    queryKey: ['alunos-do-professor', professorId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('professor_alunos_kms')
        .select('aluno_id, primeiro_nome')
        .eq('professor_id', professorId!)
        .order('primeiro_nome')
      if (error) throw error
      return data ?? []
    },
    enabled: !!professorId,
    staleTime: 5 * 60 * 1000,
  })
}

export interface AlunoEncontrado {
  aluno_id: number
  primeiro_nome: string
  professor_id: string
  professor_nome: string
}

/** Busca de aluno em TODO o roster, por primeiro nome — é o que permite anexar
 *  o ID do aluno a um incidente que não tem professor vinculado (aba Geral) ou
 *  cujo professor ainda não foi escolhido. Com professor selecionado, prefira
 *  `useAlunosDoProfessor` (lista fechada, sem homônimo de outra carteira). */
export function useBuscarAlunos(termo: string) {
  const busca = termo.trim()
  return useQuery({
    queryKey: ['buscar-alunos', busca.toLowerCase()],
    enabled: busca.length >= 2,
    staleTime: 5 * 60 * 1000,
    queryFn: async (): Promise<AlunoEncontrado[]> => {
      const { data, error } = await supabase
        .from('professor_alunos_kms')
        .select('aluno_id, primeiro_nome, professor_id, professor:professores!professor_id (nome)')
        .ilike('primeiro_nome', `%${busca}%`)
        .order('primeiro_nome')
        .limit(8)
      if (error) throw error
      return (data ?? []).map(row => {
        const r = row as unknown as {
          aluno_id: number; primeiro_nome: string; professor_id: string
          professor?: { nome: string } | { nome: string }[] | null
        }
        const prof = Array.isArray(r.professor) ? r.professor[0] : r.professor
        return {
          aluno_id: r.aluno_id,
          primeiro_nome: r.primeiro_nome,
          professor_id: r.professor_id,
          professor_nome: prof?.nome ?? '—',
        }
      })
    },
  })
}

/** Categorias de incidentes sobre professor (aluno, sala de aula, conduta). */
export const CATEGORIAS_PROFESSOR = [
  'No-show',
  'Erros de lançamento',
  'Reclamação',
  'Muitas faltas',
  'Muitas pendências',
  'Problemas didáticos reportados em atendimento',
  'Profissionalismo',
  'Organização',
  'Problemas graves de professores',
] as const

/** O que a categoria quer dizer, quando o nome sozinho engana. Aparece como
 *  ajuda embaixo do seletor de categoria. */
export const DESCRICAO_CATEGORIA: Record<string, string> = {
  'No-show': 'O professor faltou à 1ª aula do aluno.',
}

/** Categorias gerais — questões administrativas/operacionais que não dependem de um professor específico. */
export const CATEGORIAS_GERAL = [
  'Questões administrativas',
  'Ocorrências gerais',
  'Problemas de cadastro de alunos/turmas',
  'Problemas em procedimentos do suporte do aluno',
  'Problemas em procedimentos de vendedores',
] as const

/** Categorias da aba Plataforma — bugs e melhorias reportados ao TI. */
export const CATEGORIAS_PLATAFORMA = ['Bugs', 'Melhorias'] as const

/** Categorias que NÃO são falha do professor — bug do sistema aberto "sobre" ele.
 *  Ficam fora do veredito de confiabilidade e do ranking, mas continuam
 *  aparecendo normalmente na listagem de incidentes.
 *
 *  É uma lista SEPARADA de CATEGORIAS_PLATAFORMA de propósito: aquela monta o
 *  seletor de categoria dos formulários, e 'Plataforma' é um valor LEGADO que não
 *  deve virar opção nova de cadastro — só precisa parar de contar. Entrou em
 *  2026-08-24, ao medir que 66 incidentes em 90 dias com esse problem_type eram
 *  coisas como "erro ao autorizar o pagamento pelo sistema novo" e "na agenda, a
 *  edição break está dando erro": o professor era quem REPORTAVA, e levava a
 *  culpa por isso nas três superfícies. */
export const CATEGORIAS_NAO_IMPUTAVEIS = [...CATEGORIAS_PLATAFORMA, 'Plataforma'] as const

/** Categorias visíveis só pra coordenação/admin — ocultas de suporte/suporte_aluno
 *  tanto na UI (filtros/formulários) quanto por RLS (ver migration 20260723). */
export const CATEGORIAS_COORD_ONLY = [
  'Problemas em procedimentos do suporte do aluno',
  'Problemas em procedimentos de vendedores',
  'Problemas graves de professores',
] as const

/** Lista combinada — usada no filtro "todas categorias" da listagem. */
export const CATEGORIAS_INCIDENTE = [...CATEGORIAS_PROFESSOR, ...CATEGORIAS_GERAL, ...CATEGORIAS_PLATAFORMA] as const

/** Filtra categorias coordenação-only de uma lista, a menos que `podeVer` seja true. */
export function categoriasVisiveis(categorias: readonly string[], podeVer: boolean): string[] {
  return podeVer ? [...categorias] : categorias.filter(c => !(CATEGORIAS_COORD_ONLY as readonly string[]).includes(c))
}

export type Aba = 'professor' | 'geral' | 'plataforma'

/** Aba de um incidente: derivada de professor_id + categoria, nunca armazenada.
 *  Categoria de Plataforma manda mais que professor_id — um bug/melhoria com
 *  professor/aluno vinculado (pra ajudar o TI) continua na aba Plataforma. */
export function abaDoIncidente(i: Pick<Incidente, 'professor_id' | 'problem_type'>): Aba {
  if ((CATEGORIAS_PLATAFORMA as readonly string[]).includes(i.problem_type)) return 'plataforma'
  if (i.professor_id) return 'professor'
  return 'geral'
}

export type StatusChamado = 'aberto' | 'em_andamento' | 'concluido'
export type Natureza = 'informe' | 'desafio'
export type TiStatus = 'chamado_aberto' | 'em_analise_ti'

export interface Incidente {
  id: string
  professor_id: string | null
  teacher_name: string
  /** ID do professor no King (professores.kms_id) — vem por join, não é coluna do incidente. */
  professor_kms_id: string | null
  aluno_nome: string | null
  /** ID do aluno no King. Snapshot na criação — o roster é reescrito a cada sync. */
  aluno_id: number | null
  /** Quando o problema ACONTECEU (≠ created_at, quando foi registrado). */
  ocorrido_em: string | null
  /** Como aconteceu, passo a passo. `description` é "o que exatamente é o problema". */
  passos: string | null
  coordinator: string
  created_by: string | null
  problem_type: string
  urgency: string
  description: string
  solution: string
  needs_follow_up: boolean
  resolved: boolean
  resolved_at: string | null
  /** Data-limite de resolução (SLA). Sugerida pela prioridade na criação, editável. */
  prazo_resolucao: string | null
  /** Por que é Urgente — obrigatória nesse nível (gatilho no banco). */
  urgencia_justificativa: string | null
  /** Até quando alguém precisa assumir. Calculado no banco pela prioridade. */
  prazo_primeira_acao: string | null
  /** Primeira vez que alguém assumiu ou concluiu (largar não apaga). */
  primeira_acao_em: string | null
  /** Informe: quem leu e quando. Sem ciência = informe novo. */
  ciente_por: string | null
  ciente_por_nome: string | null
  ciente_em: string | null
  assumido_por: string | null
  assumido_em: string | null
  assumido_por_nome: string | null
  responsavel_id: string | null
  responsavel_nome: string | null
  created_at: string
  image_urls: string[]
  natureza: Natureza | null
  ti_status: TiStatus | null
}

/** Estado derivado do chamado a partir de resolved + assumido_por. */
export function statusChamado(i: Pick<Incidente, 'resolved' | 'assumido_por'>): StatusChamado {
  if (i.resolved) return 'concluido'
  if (i.assumido_por) return 'em_andamento'
  return 'aberto'
}

/** natureza é opcional/nullable — linhas antigas sem valor são tratadas como "desafio" (fluxo normal). */
export function natureza(i: Pick<Incidente, 'natureza'>): Natureza {
  return i.natureza ?? 'desafio'
}

/** Rótulos + microcopy da natureza. Mantém "Desafio"/"Informe" (vocabulário do
 *  King) sempre acompanhados de uma frase em linguagem simples que explica a
 *  consequência — é o que desfaz a confusão na criação do incidente. */
export const NATUREZA_META: Record<Natureza, {
  label: string     // termo do King (chip)
  titulo: string    // o que a pessoa quer fazer, em linguagem simples
  descricao: string // consequência da escolha
  verbo: string     // rótulo do botão de confirmar
}> = {
  desafio: {
    label: 'Desafio',
    titulo: 'Resolver um problema',
    descricao: 'Entra na fila, alguém assume e é acompanhado até resolver. Tem prioridade e prazo.',
    verbo: 'Abrir chamado',
  },
  informe: {
    label: 'Informe',
    titulo: 'Só deixar registrado',
    descricao: 'Fica no histórico do professor como sinal. Não tem prazo: a coordenação marca como lido.',
    verbo: 'Registrar informe',
  },
}

const SELECT_INCIDENTE = 'id, professor_id, teacher_name, aluno_nome, aluno_id, ocorrido_em, passos, coordinator, created_by, problem_type, urgency, description, solution, needs_follow_up, resolved, resolved_at, prazo_resolucao, urgencia_justificativa, prazo_primeira_acao, primeira_acao_em, ciente_por, ciente_em, assumido_por, assumido_em, responsavel_id, created_at, image_urls, natureza, ti_status, assumido_por_perfil:profiles!assumido_por (nome), responsavel_perfil:profiles!responsavel_id (nome), ciente_perfil:profiles!ciente_por (nome), professor:professores!professor_id (kms_id)'

type Embed<T> = T | T[] | null | undefined

/** Achata os joins (perfis + professor) numa linha de `Incidente`. PostgREST
 *  devolve o embed como objeto ou array conforme a cardinalidade — daí o `um()`. */
function normalizarIncidente(row: unknown): Incidente {
  const { assumido_por_perfil, responsavel_perfil, ciente_perfil, professor, ...i } = row as Record<string, unknown> & {
    assumido_por_perfil?: Embed<{ nome: string }>
    responsavel_perfil?: Embed<{ nome: string }>
    ciente_perfil?: Embed<{ nome: string }>
    professor?: Embed<{ kms_id: string | null }>
  }
  const um = <T,>(v: Embed<T>): T | null => (Array.isArray(v) ? v[0] ?? null : v ?? null)
  return {
    ...(i as unknown as Incidente),
    image_urls: (i as { image_urls?: string[] }).image_urls ?? [],
    assumido_por_nome: um(assumido_por_perfil)?.nome ?? null,
    responsavel_nome: um(responsavel_perfil)?.nome ?? null,
    ciente_por_nome: um(ciente_perfil)?.nome ?? null,
    professor_kms_id: um(professor)?.kms_id ?? null,
  }
}

/** Todos os incidentes — com ou sem professor vinculado ("desafios"). Mês de
 *  Análise fica de fora, já tem fluxo e tela própria (ver useMesAnalise.ts). */
export function useIncidentes(enabled = true) {
  return useQuery({
    queryKey: ['incidentes'],
    enabled,
    queryFn: async () => {
      const data = await buscarTudo((de, ate) => supabase
        .from('nexus_incidents')
        .select(SELECT_INCIDENTE)
        .neq('problem_type', PROBLEM_TYPE_MES_ANALISE)
        .order('created_at', { ascending: false })
        .order('id')
        .range(de, ate))
      return data.map(normalizarIncidente)
    },
  })
}

/** Um único incidente por id — usado no detalhe da tarefa (mostra infos + fotos
 *  do desafio que originou a tarefa). Só busca quando `id` está preenchido. */
export function useIncidente(id: string | null | undefined) {
  return useQuery({
    queryKey: ['incidente', id],
    enabled: !!id,
    queryFn: async (): Promise<Incidente | null> => {
      const { data, error } = await supabase
        .from('nexus_incidents')
        .select(SELECT_INCIDENTE)
        .eq('id', id!)
        .maybeSingle()
      if (error) throw error
      if (!data) return null
      return normalizarIncidente(data)
    },
  })
}

export function useCriarIncidente() {
  const qc = useQueryClient()
  const { profile } = useAuth()
  return useMutation({
    mutationFn: async (input: {
      problem_type: string
      urgency: string
      description: string
      needs_follow_up: boolean
      professor_id?: string | null
      /** Rótulo livre quando não há professor vinculado (o "desafio") — cai no problem_type se vazio. */
      titulo_livre?: string
      /** Nome do aluno referido no incidente — sempre opcional, com ou sem professor vinculado. */
      aluno_nome?: string
      /** ID do aluno no King. Vem do roster ao escolher na busca, ou digitado à mão. */
      aluno_id?: number | null
      /** Quando o problema aconteceu (ISO). Diferente de created_at. */
      ocorrido_em?: string | null
      /** Como aconteceu, passo a passo. */
      passos?: string | null
      /** URLs de imagens já enviadas ao Storage (bucket "incidentes"). */
      image_urls?: string[]
      /** Informe (só registro) ou Desafio (segue o fluxo normal de resolução). Default: desafio. */
      natureza?: Natureza
      /** Só pra categorias da aba Plataforma — estado inicial do chamado junto ao TI. */
      ti_status?: TiStatus | null
      /** Data-limite de resolução (ISO). Sugerida pela prioridade, editável. */
      prazo_resolucao?: string | null
      /** Obrigatória quando a prioridade é Urgente. */
      urgencia_justificativa?: string | null
    }) => {
      let teacherName: string
      if (input.professor_id) {
        const { data: professor, error: e0 } = await supabase
          .from('professores').select('nome').eq('id', input.professor_id).maybeSingle()
        if (e0) throw e0
        if (!professor) throw new Error('Professor não encontrado.')
        teacherName = professor.nome
      } else {
        teacherName = input.titulo_livre?.trim() || input.problem_type
      }

      const nowIso = new Date().toISOString()
      const id = crypto.randomUUID()
      const { error } = await supabase.from('nexus_incidents').insert({
        id,
        teacher_name: teacherName,
        aluno_nome: input.aluno_nome?.trim() || null,
        aluno_id: input.aluno_id ?? null,
        ocorrido_em: input.ocorrido_em ?? null,
        passos: input.passos?.trim() || null,
        coordinator: profile?.nome ?? 'KTM',
        problem_type: input.problem_type,
        urgency: input.urgency,
        urgencia_justificativa: input.urgencia_justificativa?.trim() || null,
        description: input.description.trim(),
        solution: '',
        needs_follow_up: input.needs_follow_up,
        resolved: false,
        resolved_at: null,
        prazo_resolucao: input.prazo_resolucao ?? null,
        under_analysis: false,
        incident_mode: input.professor_id ? 'professor' : 'interno',
        image_urls: input.image_urls ?? [],
        natureza: input.natureza ?? 'desafio',
        ti_status: input.ti_status ?? null,
        created_at: nowIso,
        professor_id: input.professor_id ?? null,
        created_by: profile?.id ?? null,
        synced_at: nowIso,
      })
      if (error) throw error
      // O chamado no Bitrix aberto junto com o incidente precisa do id.
      return id
    },
    onSuccess: (_data, vars) => {
      qc.invalidateQueries({ queryKey: ['incidentes'] })
      qc.invalidateQueries({ queryKey: ['tarefas'] }) // triggers de sync mexem nas tarefas
      if (vars.professor_id) qc.invalidateQueries({ queryKey: ['nexus-dados', vars.professor_id] })
    },
  })
}

/** Edita os campos de conteúdo de um incidente (não muda o professor vinculado). */
export function useAtualizarIncidente() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (input: {
      id: string
      problem_type: string
      urgency: string
      description: string
      needs_follow_up: boolean
      aluno_nome?: string | null
      /** ID do aluno no King. undefined = não mexe; null limpa. */
      aluno_id?: number | null
      /** Quando aconteceu (ISO). undefined = não mexe; null limpa. */
      ocorrido_em?: string | null
      /** Como aconteceu, passo a passo. undefined = não mexe; null limpa. */
      passos?: string | null
      /** Só para incidentes gerais (sem professor): o rótulo livre exibido. */
      titulo_livre?: string
      professor_id?: string | null
      natureza?: Natureza
      /** Data-limite de resolução (ISO). undefined = não mexe; null limpa. */
      prazo_resolucao?: string | null
      /** Obrigatória ao passar para Urgente. undefined = não mexe. */
      urgencia_justificativa?: string | null
    }) => {
      const patch: Record<string, unknown> = {
        problem_type: input.problem_type,
        urgency: input.urgency,
        description: input.description.trim(),
        needs_follow_up: input.needs_follow_up,
        aluno_nome: input.aluno_nome?.trim() || null,
        natureza: input.natureza ?? 'desafio',
      }
      // undefined = manter o valor atual (edições que não tocam no campo não o apagam).
      if (input.prazo_resolucao !== undefined) patch.prazo_resolucao = input.prazo_resolucao
      if (input.urgencia_justificativa !== undefined) patch.urgencia_justificativa = input.urgencia_justificativa?.trim() || null
      if (input.aluno_id !== undefined) patch.aluno_id = input.aluno_id
      if (input.ocorrido_em !== undefined) patch.ocorrido_em = input.ocorrido_em
      if (input.passos !== undefined) patch.passos = input.passos?.trim() || null
      // Para geral, o teacher_name é o rótulo livre (cai no problem_type se vazio).
      if (!input.professor_id) {
        patch.teacher_name = input.titulo_livre?.trim() || input.problem_type
      }
      const { data, error } = await supabase
        .from('nexus_incidents')
        .update(patch)
        .eq('id', input.id)
        .select('id')
      if (error) throw error
      if (!data || data.length === 0) {
        throw new Error('Nada foi atualizado — você não tem permissão para editar este chamado.')
      }
    },
    onSuccess: (_data, vars) => {
      qc.invalidateQueries({ queryKey: ['incidentes'] })
      qc.invalidateQueries({ queryKey: ['tarefas'] }) // triggers de sync mexem nas tarefas
      if (vars.professor_id) qc.invalidateQueries({ queryKey: ['nexus-dados', vars.professor_id] })
    },
  })
}

/** Assumir um incidente (começar a resolver) — passa pra "em andamento". */
export function useAssumirIncidente() {
  const qc = useQueryClient()
  const { profile } = useAuth()
  return useMutation({
    mutationFn: async ({ id }: { id: string; professor_id?: string | null }) => {
      const { data, error } = await supabase
        .from('nexus_incidents')
        .update({ assumido_por: profile?.id ?? null, assumido_em: new Date().toISOString() })
        .eq('id', id)
        .select('id')
      if (error) throw error
      if (!data || data.length === 0) throw new Error('Nada foi atualizado — sem permissão para assumir este chamado.')
    },
    onSuccess: (_data, vars) => {
      qc.invalidateQueries({ queryKey: ['incidentes'] })
      qc.invalidateQueries({ queryKey: ['tarefas'] }) // triggers de sync mexem nas tarefas
      if (vars.professor_id) qc.invalidateQueries({ queryKey: ['nexus-dados', vars.professor_id] })
    },
  })
}

/** Alterna o estado de atendimento do TI (só faz sentido pra aba Plataforma) —
 *  ação rápida, independente do fluxo aberto/em_andamento/concluido. */
export function useAtualizarTiStatus() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, ti_status }: { id: string; ti_status: TiStatus }) => {
      const { data, error } = await supabase
        .from('nexus_incidents')
        .update({ ti_status })
        .eq('id', id)
        .select('id')
      if (error) throw error
      if (!data || data.length === 0) throw new Error('Nada foi atualizado — sem permissão para editar este chamado.')
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['incidentes'] })
    },
  })
}

/** Informe: marcar (ou desmarcar) como lido pela coordenação. */
export function useCienteInforme() {
  const qc = useQueryClient()
  const { profile } = useAuth()
  return useMutation({
    mutationFn: async ({ id, ciente }: { id: string; ciente: boolean }) => {
      const { data, error } = await supabase
        .from('nexus_incidents')
        .update(ciente
          ? { ciente_por: profile?.id ?? null, ciente_em: new Date().toISOString() }
          : { ciente_por: null, ciente_em: null })
        .eq('id', id)
        .select('id')
      if (error) throw error
      if (!data || data.length === 0) throw new Error('Nada foi atualizado — sem permissão para este informe.')
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['incidentes'] })
    },
  })
}

export interface MudancaPrioridade {
  id: string
  de: string | null
  para: string
  justificativa: string | null
  alterado_por_nome: string | null
  alterado_em: string
}

/** Histórico de prioridade de um incidente (gravado por gatilho no banco). */
export function useHistoricoPrioridade(incidenteId: string | null | undefined) {
  return useQuery({
    queryKey: ['incidente-prioridade-historico', incidenteId],
    enabled: !!incidenteId,
    queryFn: async (): Promise<MudancaPrioridade[]> => {
      const { data, error } = await supabase
        .from('incidente_prioridade_historico')
        .select('id, de, para, justificativa, alterado_por, alterado_em')
        .eq('incidente_id', incidenteId!)
        .order('alterado_em')
      if (error) throw error
      const linhas = data ?? []
      // Nome via perfis_publicos: join aninhado em profiles volta NULL pela RLS.
      const ids = [...new Set(linhas.map(l => l.alterado_por).filter((v): v is string => !!v))]
      const nomes = new Map<string, string>()
      if (ids.length) {
        const { data: perfis } = await supabase.from('perfis_publicos').select('id, nome').in('id', ids)
        for (const p of perfis ?? []) nomes.set(p.id as string, p.nome as string)
      }
      return linhas.map(l => ({
        id: l.id, de: l.de, para: l.para, justificativa: l.justificativa, alterado_em: l.alterado_em,
        alterado_por_nome: l.alterado_por ? nomes.get(l.alterado_por) ?? null : null,
      }))
    },
  })
}

/** Largar um incidente assumido — volta pra "em aberto". */
export function useLargarIncidente() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ id }: { id: string; professor_id?: string | null }) => {
      const { error } = await supabase
        .from('nexus_incidents')
        .update({ assumido_por: null, assumido_em: null })
        .eq('id', id)
      if (error) throw error
    },
    onSuccess: (_data, vars) => {
      qc.invalidateQueries({ queryKey: ['incidentes'] })
      qc.invalidateQueries({ queryKey: ['tarefas'] }) // triggers de sync mexem nas tarefas
      if (vars.professor_id) qc.invalidateQueries({ queryKey: ['nexus-dados', vars.professor_id] })
    },
  })
}

export function useResolverIncidente() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, solution }: { id: string; solution: string; professor_id?: string | null }) => {
      const { error } = await supabase
        .from('nexus_incidents')
        .update({ resolved: true, resolved_at: new Date().toISOString(), solution: solution.trim() })
        .eq('id', id)
      if (error) throw error
    },
    onSuccess: (_data, vars) => {
      qc.invalidateQueries({ queryKey: ['incidentes'] })
      qc.invalidateQueries({ queryKey: ['tarefas'] }) // triggers de sync mexem nas tarefas
      if (vars.professor_id) qc.invalidateQueries({ queryKey: ['nexus-dados', vars.professor_id] })
    },
  })
}

export function useExcluirIncidente() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ id }: { id: string; professor_id?: string | null }) => {
      const { error } = await supabase.from('nexus_incidents').delete().eq('id', id)
      if (error) throw error
    },
    onSuccess: (_data, vars) => {
      qc.invalidateQueries({ queryKey: ['incidentes'] })
      qc.invalidateQueries({ queryKey: ['problemas-abertos'] })
      if (vars.professor_id) qc.invalidateQueries({ queryKey: ['nexus-dados', vars.professor_id] })
    },
  })
}

export function useReabrirIncidente() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ id }: { id: string; professor_id?: string | null }) => {
      const { error } = await supabase
        .from('nexus_incidents')
        .update({ resolved: false, resolved_at: null })
        .eq('id', id)
      if (error) throw error
    },
    onSuccess: (_data, vars) => {
      qc.invalidateQueries({ queryKey: ['incidentes'] })
      qc.invalidateQueries({ queryKey: ['tarefas'] }) // triggers de sync mexem nas tarefas
      if (vars.professor_id) qc.invalidateQueries({ queryKey: ['nexus-dados', vars.professor_id] })
    },
  })
}
