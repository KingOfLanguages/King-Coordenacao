import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { supabase } from '@/lib/supabase'
import { buscarTudo } from '@/lib/buscarTudo'
import { invocarFuncao } from '@/lib/invocarFuncao'

// ─────────────────────────────────────────────────────────────────────────────
// Lado da COORDENAÇÃO do Welcome Path — dentro do app, com sessão do Supabase.
//
// Leitura direta nas tabelas (RLS libera SELECT para qualquer autenticado).
// Escrita de conteúdo também é direta (a policy exige pode_gerir_welcome_path).
// Já o que mexe no progresso do professor passa por RPC SECURITY DEFINER: as
// tabelas de progresso/respostas não têm policy de INSERT/UPDATE nenhuma.
// ─────────────────────────────────────────────────────────────────────────────

/** Mesmas chaves da área de materiais da King (KMS) + extensões nossas
 *  (imagem, html, lista, divisor, botao, citacao). Ver as migrations 20260740
 *  e 20260749. */
export type TipoBlocoAdmin =
  | 'h1' | 'h2' | 'text' | 'video' | 'imagem' | 'callout' | 'html'
  | 'lista' | 'divisor' | 'botao' | 'citacao' | 'galeria' | 'embed'
export type TipoQuestaoAdmin =
  | 'multipla_escolha' | 'multipla_selecao' | 'verdadeiro_falso' | 'dissertativa'

export type EtapaAdmin = {
  id: string
  ordem: number
  titulo: string
  descricao: string
  ativa: boolean
  obrigatoria: boolean
  nota_minima: number
  prazo_dias: number | null
  liberacao_dia: number | null
  notas_coordenacao: string | null
  minutos_estimados: number | null
}

export type BlocoAdmin = {
  id: string
  etapa_id: string
  ordem: number
  tipo: TipoBlocoAdmin
  titulo: string | null
  conteudo: string | null
  url: string | null
  meta: Record<string, unknown>
}

export type QuestaoAdmin = {
  id: string
  etapa_id: string
  bloco_id: string | null
  ordem: number
  tipo: TipoQuestaoAdmin
  enunciado: string
  opcoes: string[]
  corretas: number[]
  explicacao: string | null
  peso: number
  obrigatoria: boolean
}

export type ProgressoAdmin = {
  id: string
  professor_id: string
  etapa_id: string
  iniciada_em: string | null
  concluida_em: string | null
  tempo_segundos: number
  nota: number | null
  tentativas: number
  observacao: string | null
  liberada_manualmente: boolean
  revisao_pendente: boolean
}

export type RespostaAdmin = {
  id: string
  professor_id: string
  questao_id: string
  tentativa: number
  resposta: { opcoes?: number[]; texto?: string }
  correta: boolean | null
  comentario_revisao: string | null
  revisado_em: string | null
  created_at: string
  questao?: {
    id: string; etapa_id: string; ordem: number; tipo: TipoQuestaoAdmin
    enunciado: string; opcoes: string[]; corretas: number[]
  } | null
}

// ─── Upload de mídia ──────────────────────────────────────────────────────────

const BUCKET_WELCOME_PATH       = 'welcome-path'
const BUCKET_WELCOME_PATH_VIDEO = 'welcome-path-video'

/** Envia um arquivo pro bucket e devolve a URL pública. Nome aleatório (uuid)
 *  evita colisão; os buckets são públicos pra renderização direta no portal do
 *  professor. Mesma mecânica de uploadImagemIncidente. */
async function uploadArquivo(bucket: string, file: File, extPadrao: string): Promise<string> {
  const ext = file.name.split('.').pop()?.toLowerCase().replace(/[^a-z0-9]/g, '') || extPadrao
  const caminho = `${crypto.randomUUID()}.${ext}`
  const { error } = await supabase.storage
    .from(bucket)
    .upload(caminho, file, { cacheControl: '3600', contentType: file.type || undefined, upsert: false })
  if (error) throw error
  return supabase.storage.from(bucket).getPublicUrl(caminho).data.publicUrl
}

export function uploadImagemWelcomePath(file: File): Promise<string> {
  return uploadArquivo(BUCKET_WELCOME_PATH, file, 'png')
}

export function uploadVideoWelcomePath(file: File): Promise<string> {
  return uploadArquivo(BUCKET_WELCOME_PATH_VIDEO, file, 'mp4')
}

// ─── Conteúdo ─────────────────────────────────────────────────────────────────

/** Todas as etapas, inclusive as inativas — a coordenação precisa vê-las. */
export function useEtapasAdmin() {
  return useQuery({
    queryKey: ['wp-admin', 'etapas'],
    queryFn: async (): Promise<EtapaAdmin[]> => {
      const { data, error } = await supabase
        .from('welcome_path_etapas')
        .select('id, ordem, titulo, descricao, ativa, obrigatoria, nota_minima, prazo_dias, liberacao_dia, notas_coordenacao, minutos_estimados')
        .order('ordem', { ascending: true })
      if (error) throw error
      return (data ?? []) as EtapaAdmin[]
    },
  })
}

export function useBlocosAdmin(etapaId: string | null) {
  return useQuery({
    queryKey: ['wp-admin', 'blocos', etapaId],
    enabled: !!etapaId,
    queryFn: async (): Promise<BlocoAdmin[]> => {
      const { data, error } = await supabase
        .from('welcome_path_blocos')
        .select('*')
        .eq('etapa_id', etapaId!)
        .order('ordem', { ascending: true })
      if (error) throw error
      return (data ?? []) as BlocoAdmin[]
    },
  })
}

export function useQuestoesAdmin(etapaId: string | null) {
  return useQuery({
    queryKey: ['wp-admin', 'questoes', etapaId],
    enabled: !!etapaId,
    queryFn: async (): Promise<QuestaoAdmin[]> => {
      const { data, error } = await supabase
        .from('welcome_path_questoes')
        .select('*')
        .eq('etapa_id', etapaId!)
        .order('ordem', { ascending: true })
      if (error) throw error
      return (data ?? []) as QuestaoAdmin[]
    },
  })
}

/** Invalida tudo que depende do conteúdo da trilha (inclusive o que o portal lê). */
function useInvalidarConteudo() {
  const qc = useQueryClient()
  return () => {
    qc.invalidateQueries({ queryKey: ['wp-admin'] })
    qc.invalidateQueries({ queryKey: ['wp'] })
  }
}

export function useSalvarEtapa() {
  const invalidar = useInvalidarConteudo()
  return useMutation({
    mutationFn: async ({ id, ...campos }: Partial<EtapaAdmin> & { id: string }) => {
      const { error } = await supabase.from('welcome_path_etapas').update(campos).eq('id', id)
      if (error) throw new Error(error.message)
    },
    onSuccess: invalidar,
  })
}

export function useCriarEtapa() {
  const invalidar = useInvalidarConteudo()
  return useMutation({
    mutationFn: async (ordem: number) => {
      const { data, error } = await supabase
        .from('welcome_path_etapas')
        .insert({ ordem, titulo: `Etapa ${ordem}`, descricao: '' })
        .select('id')
        .single()
      if (error) throw new Error(error.message)
      return data.id as string
    },
    onSuccess: invalidar,
  })
}

export function useExcluirEtapa() {
  const invalidar = useInvalidarConteudo()
  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from('welcome_path_etapas').delete().eq('id', id)
      if (error) throw new Error(error.message)
    },
    onSuccess: invalidar,
  })
}

/** Troca a etapa de lugar com a vizinha. RPC porque a troca precisa das duas
 *  linhas atualizadas na mesma transação. */
export function useMoverEtapa() {
  const invalidar = useInvalidarConteudo()
  return useMutation({
    mutationFn: async ({ id, direcao }: { id: string; direcao: -1 | 1 }) => {
      const { error } = await supabase.rpc('wp_mover_etapa', { p_id: id, p_direcao: direcao })
      if (error) throw new Error(error.message)
    },
    onSuccess: invalidar,
  })
}

export function useSalvarBloco() {
  const invalidar = useInvalidarConteudo()
  return useMutation({
    mutationFn: async (bloco: Partial<BlocoAdmin> & { etapa_id: string }) => {
      const { id, ...campos } = bloco
      const { error } = id
        ? await supabase.from('welcome_path_blocos').update(campos).eq('id', id)
        : await supabase.from('welcome_path_blocos').insert(campos)
      if (error) throw new Error(error.message)
    },
    onSuccess: invalidar,
  })
}

/** Insere um bloco numa posição arbitrária (não só no fim). `posicao` é o valor
 *  de `ordem` que o bloco novo vai ocupar — a RPC empurra o resto pra frente.
 *  Serve tanto o "adicionar aqui" quanto o "duplicar" (é só mandar os campos
 *  copiados do original). Devolve o id do bloco criado. */
export function useInserirBloco() {
  const invalidar = useInvalidarConteudo()
  return useMutation({
    mutationFn: async (input: {
      etapa_id: string
      posicao: number
      tipo: TipoBlocoAdmin
      titulo?: string | null
      conteudo?: string | null
      url?: string | null
      meta?: Record<string, unknown>
    }): Promise<string> => {
      const { data, error } = await supabase.rpc('wp_inserir_bloco', {
        p_etapa_id: input.etapa_id,
        p_posicao:  input.posicao,
        p_tipo:     input.tipo,
        p_titulo:   input.titulo ?? null,
        p_conteudo: input.conteudo ?? null,
        p_url:      input.url ?? null,
        p_meta:     input.meta ?? {},
      })
      if (error) throw new Error(error.message)
      return data as string
    },
    onSuccess: invalidar,
  })
}

export function useExcluirBloco() {
  const invalidar = useInvalidarConteudo()
  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from('welcome_path_blocos').delete().eq('id', id)
      if (error) throw new Error(error.message)
    },
    onSuccess: invalidar,
  })
}

/** Grava a ordem inteira dos blocos de uma etapa de uma vez — é o que sustenta o
 *  arrastar-e-soltar. Optimistic: reordena o cache na hora pra lista não piscar
 *  enquanto a RPC vai e volta; desfaz se der erro. */
export function useReordenarBlocos() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ etapa_id, ids }: { etapa_id: string; ids: string[] }) => {
      const { error } = await supabase.rpc('wp_reordenar_blocos', { p_etapa_id: etapa_id, p_ids: ids })
      if (error) throw new Error(error.message)
    },
    onMutate: async ({ etapa_id, ids }) => {
      const key = ['wp-admin', 'blocos', etapa_id]
      await qc.cancelQueries({ queryKey: key })
      const anterior = qc.getQueryData<BlocoAdmin[]>(key)
      if (anterior) {
        const porId = new Map(anterior.map(b => [b.id, b]))
        const nova = ids
          .map((id, i) => { const b = porId.get(id); return b ? { ...b, ordem: i } : null })
          .filter((b): b is BlocoAdmin => b != null)
        qc.setQueryData(key, nova)
      }
      return { key, anterior }
    },
    onError: (_e, _v, ctx) => {
      if (ctx?.anterior) qc.setQueryData(ctx.key, ctx.anterior)
      toast.error('Não foi possível reordenar.')
    },
    onSettled: (_d, _e, { etapa_id }) => {
      qc.invalidateQueries({ queryKey: ['wp-admin', 'blocos', etapa_id] })
      qc.invalidateQueries({ queryKey: ['wp'] })
    },
  })
}

export function useSalvarQuestao() {
  const invalidar = useInvalidarConteudo()
  return useMutation({
    mutationFn: async (questao: Partial<QuestaoAdmin> & { etapa_id: string }) => {
      const { id, ...campos } = questao
      const { error } = id
        ? await supabase.from('welcome_path_questoes').update(campos).eq('id', id)
        : await supabase.from('welcome_path_questoes').insert(campos)
      if (error) throw new Error(error.message)
    },
    onSuccess: invalidar,
  })
}

export function useExcluirQuestao() {
  const invalidar = useInvalidarConteudo()
  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from('welcome_path_questoes').delete().eq('id', id)
      if (error) throw new Error(error.message)
    },
    onSuccess: invalidar,
  })
}

// ─── Progresso dos professores ────────────────────────────────────────────────

/** Todo o progresso da trilha, de todos os professores. A tabela é pequena
 *  (professores em onboarding × etapas), então uma leitura só evita N queries. */
export function useProgressoTodos() {
  return useQuery({
    queryKey: ['wp-admin', 'progresso'],
    queryFn: async (): Promise<ProgressoAdmin[]> => {
      const data = await buscarTudo((de, ate) => supabase
        .from('welcome_path_progresso')
        .select('*')
        .order('id')
        .range(de, ate))
      return data as ProgressoAdmin[]
    },
  })
}

/** Todas as questões da trilha, com gabarito — para o Painel da trilha. */
export function useQuestoesTodas() {
  return useQuery({
    queryKey: ['wp-admin', 'questoes-todas'],
    queryFn: async (): Promise<QuestaoAdmin[]> => {
      const { data, error } = await supabase
        .from('welcome_path_questoes')
        .select('*')
        .order('ordem', { ascending: true })
      if (error) throw error
      return (data ?? []) as QuestaoAdmin[]
    },
  })
}

export type RespostaResumo = Pick<RespostaAdmin, 'professor_id' | 'questao_id' | 'tentativa' | 'resposta' | 'correta'>

/** Todas as respostas da trilha, só o que o Painel precisa. Uma linha por
 *  questão × tentativa × professor: poucas centenas por turma. */
export function useRespostasTodas() {
  return useQuery({
    queryKey: ['wp-admin', 'respostas-todas'],
    queryFn: async (): Promise<RespostaResumo[]> => {
      const data = await buscarTudo((de, ate) => supabase
        .from('welcome_path_respostas')
        .select('professor_id, questao_id, tentativa, resposta, correta')
        .order('id')
        .range(de, ate))
      return data as RespostaResumo[]
    },
  })
}

/** Respostas de um professor numa etapa, com a questão junto — é o que a
 *  coordenação lê para revisar dissertativa e ver onde ele tropeçou. */
export function useRespostasProfessor(professorId: string | null, etapaId: string | null) {
  return useQuery({
    queryKey: ['wp-admin', 'respostas', professorId, etapaId],
    enabled: !!professorId && !!etapaId,
    queryFn: async (): Promise<RespostaAdmin[]> => {
      const { data: questoes, error: errQ } = await supabase
        .from('welcome_path_questoes')
        .select('id, etapa_id, ordem, tipo, enunciado, opcoes, corretas')
        .eq('etapa_id', etapaId!)
        .order('ordem', { ascending: true })
      if (errQ) throw errQ
      if (!questoes?.length) return []

      const { data, error } = await supabase
        .from('welcome_path_respostas')
        .select('*')
        .eq('professor_id', professorId!)
        .in('questao_id', questoes.map(q => q.id))
        .order('tentativa', { ascending: false })
      if (error) throw error

      const porId = new Map(questoes.map(q => [q.id, q]))
      return ((data ?? []) as RespostaAdmin[]).map(r => ({ ...r, questao: porId.get(r.questao_id) ?? null }))
    },
  })
}

// ─── Prazo e acompanhamento (migration 20260794) ──────────────────────────────

/** Uma linha por professor no acompanhamento da trilha — `wp_acompanhamento()`.
 *  Quem entra: no modo "só liberados" (22/10/2026, migration 20260810), quem
 *  foi liberado ou dispensado; no modo "todos", também o ativo que entrou na
 *  King desde 07/10/2026 ou que já abriu a trilha. A situação (bloqueado,
 *  acabando…) é decidida na tela, porque depende do relógio de quem olha. */
export type AcompanhamentoTrilha = {
  professor_id: string
  nome: string
  telefone: string | null
  data_inicio: string | null
  grupo: string | null
  coordenador: string | null
  primeiro_acesso_em: string | null
  prazo_em: string | null
  concluida_em: string | null
  ultima_atividade_em: string | null
  desbloqueios: number
  etapas_obrigatorias: number
  etapas_concluidas: number
  etapas_visiveis: number
  etapa_atual_numero: number | null
  etapa_atual_titulo: string | null
  tempo_segundos: number
  nota_media: number | null
  revisao_pendente: boolean
  so_falta_revisao: boolean
  primeira_reuniao_em: string | null
  reuniao_marcada_em: string | null
  /** Dispensa da trilha (migration 20260800): quando, nome de quem fez e o motivo. */
  dispensado_em: string | null
  dispensado_por: string | null
  motivo_dispensa: string | null
  /** Liberação e convite (migration 20260810). */
  email: string | null
  liberado_em: string | null
  /** Nome de quem liberou. */
  liberado_por: string | null
  /** Turma da liberação, ex. "Piloto RH". */
  rotulo: string | null
  /** Último convite por e-mail (pela tela ou pelo cron de 22/10). */
  convite_em: string | null
  /** O último convite saiu pelo botão da tela (senão, foi o automático). */
  convite_manual: boolean
  convite_por: string | null
  /** Etapas com dissertativa esperando nota. */
  revisoes_pendentes: number
}

export function useAcompanhamentoTrilha() {
  return useQuery({
    queryKey: ['wp-admin', 'acompanhamento'],
    // Recarrega sozinha a cada 5 min (o contador da tela anda a cada 30 s sem
    // precisar do servidor). Mais que isso só gastaria a cota de log do plano.
    refetchInterval: 5 * 60_000,
    queryFn: async (): Promise<AcompanhamentoTrilha[]> => {
      const { data, error } = await supabase.rpc('wp_acompanhamento')
      if (error) throw error
      return (data ?? []) as AcompanhamentoTrilha[]
    },
  })
}

// ─── Quem faz a trilha (migration 20260810) ──────────────────────────────────

/** A chave do modo de acesso: só liberados (o grupo do RH) ou todos. */
export type ConfigTrilha = {
  so_liberados: boolean
  alterado_por: string | null
  alterado_em: string
  alterado_por_nome: string | null
}

export function useConfigTrilha() {
  return useQuery({
    queryKey: ['wp-admin', 'config'],
    queryFn: async (): Promise<ConfigTrilha> => {
      const { data, error } = await supabase
        .from('welcome_path_config')
        .select('so_liberados, alterado_por, alterado_em')
        .maybeSingle()
      if (error) throw error
      // Sem a linha, o servidor trata como restrito (wp_trilha_liberada).
      const cfg = data ?? { so_liberados: true, alterado_por: null, alterado_em: '' }
      let nome: string | null = null
      if (cfg.alterado_por) {
        const { data: p } = await supabase.from('perfis_publicos').select('nome').eq('id', cfg.alterado_por).maybeSingle()
        nome = (p as { nome: string } | null)?.nome ?? null
      }
      return { ...cfg, alterado_por_nome: nome }
    },
  })
}

export function useDefinirAcesso() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (soLiberados: boolean) => {
      const { error } = await supabase.rpc('wp_definir_acesso', { p_so_liberados: soLiberados })
      if (error) throw new Error(error.message)
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['wp-admin'] }),
  })
}

/** Ativo que ainda não foi liberado. Sem busca: os que chegaram nos últimos 30 dias. */
export type CandidatoTrilha = {
  professor_id: string
  nome: string
  email: string | null
  data_inicio: string | null
  grupo: string | null
  chegou_em: string | null
  convite_em: string | null
  abriu_trilha: boolean
}

export function useCandidatosTrilha(busca: string) {
  const termo = busca.trim()
  return useQuery({
    queryKey: ['wp-admin', 'candidatos', termo],
    // Busca de 1 letra varre a base inteira sem ajudar ninguém.
    enabled: termo.length !== 1,
    placeholderData: prev => prev,
    queryFn: async (): Promise<CandidatoTrilha[]> => {
      const { data, error } = await supabase.rpc('wp_candidatos_trilha', { p_busca: termo || null })
      if (error) throw error
      return (data ?? []) as CandidatoTrilha[]
    },
  })
}

export function useLiberarProfessores() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (v: { ids: string[]; rotulo: string }) => {
      const { data, error } = await supabase.rpc('wp_liberar_professores', {
        p_ids: v.ids,
        p_rotulo: v.rotulo.trim() || null,
      })
      if (error) throw new Error(error.message)
      return data as number
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['wp-admin'] }),
  })
}

export function useRetirarLiberacao() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (professorId: string) => {
      const { error } = await supabase.rpc('wp_retirar_liberacao', { p_professor_id: professorId })
      if (error) throw new Error(error.message)
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['wp-admin'] }),
  })
}

/** Manda (ou reenvia) o convite da trilha por e-mail — função convite-trilha. */
export function useConvidarTrilha() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (professorId: string) =>
      invocarFuncao<{ enviado: boolean; para: string; em: string }>('convite-trilha', { professorId }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['wp-admin'] }),
  })
}

export type DesbloqueioTrilha = {
  id: string
  dias: number
  prazo_anterior: string
  prazo_novo: string
  observacao: string | null
  feito_por: string | null
  feito_por_nome: string | null
  created_at: string
}

/** Histórico de desbloqueios de um professor, com o nome de quem fez. O nome
 *  vem de `perfis_publicos` em outra consulta: join em `profiles` volta NULL
 *  por causa da RLS (ver ktm-perfis-publicos-rls). */
export function useDesbloqueiosProfessor(professorId: string | null) {
  return useQuery({
    queryKey: ['wp-admin', 'desbloqueios', professorId],
    enabled: !!professorId,
    queryFn: async (): Promise<DesbloqueioTrilha[]> => {
      const { data, error } = await supabase
        .from('welcome_path_desbloqueios')
        .select('id, dias, prazo_anterior, prazo_novo, observacao, feito_por, created_at')
        .eq('professor_id', professorId!)
        .order('created_at', { ascending: false })
      if (error) throw error
      const linhas = (data ?? []) as Omit<DesbloqueioTrilha, 'feito_por_nome'>[]
      const ids = [...new Set(linhas.map(l => l.feito_por).filter((x): x is string => !!x))]
      const nomes = new Map<string, string>()
      if (ids.length) {
        const { data: perfis } = await supabase.from('perfis_publicos').select('id, nome').in('id', ids)
        for (const p of (perfis ?? []) as { id: string; nome: string }[]) nomes.set(p.id, p.nome)
      }
      return linhas.map(l => ({ ...l, feito_por_nome: l.feito_por ? nomes.get(l.feito_por) ?? null : null }))
    },
  })
}

/** Dá N dias a mais de prazo. Vencido: conta de agora; correndo: soma ao prazo. */
export function useDesbloquearPrazo() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (v: { professorId: string; dias: number; observacao?: string }) => {
      const { data, error } = await supabase.rpc('wp_desbloquear_prazo', {
        p_professor_id: v.professorId,
        p_dias: v.dias,
        p_observacao: v.observacao ?? null,
      })
      if (error) throw new Error(error.message)
      return data as string
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['wp-admin'] }),
  })
}

/** Dispensa o professor da trilha: sai da conta de pendentes e, no portal, o
 *  conteúdo fica aberto para consulta, sem relógio. */
export function useDispensarTrilha() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (v: { professorId: string; motivo?: string }) => {
      const { error } = await supabase.rpc('wp_dispensar_trilha', {
        p_professor_id: v.professorId,
        p_motivo: v.motivo ?? null,
      })
      if (error) throw new Error(error.message)
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['wp-admin'] }),
  })
}

/** Desfaz a dispensa: o professor volta a ter a trilha (e o relógio, no próximo acesso). */
export function useCancelarDispensa() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (professorId: string) => {
      const { error } = await supabase.rpc('wp_cancelar_dispensa', { p_professor_id: professorId })
      if (error) throw new Error(error.message)
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['wp-admin'] }),
  })
}

function useAcaoProgresso<T>(rpc: string, args: (input: T) => Record<string, unknown>) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (input: T) => {
      const { error } = await supabase.rpc(rpc, args(input))
      if (error) throw new Error(error.message)
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['wp-admin'] }),
  })
}

/** Destrava uma etapa fora da ordem para um professor específico. */
export function useLiberarEtapa() {
  return useAcaoProgresso<{ professorId: string; etapaId: string }>(
    'wp_liberar_etapa',
    ({ professorId, etapaId }) => ({ p_professor_id: professorId, p_etapa_id: etapaId }),
  )
}

/** Zera a etapa para o professor refazer (apaga as respostas). */
export function useResetarEtapa() {
  return useAcaoProgresso<{ professorId: string; etapaId: string }>(
    'wp_resetar_etapa',
    ({ professorId, etapaId }) => ({ p_professor_id: professorId, p_etapa_id: etapaId }),
  )
}

/** Corrige uma dissertativa; a própria função recalcula a nota da etapa. */
export function useRevisarResposta() {
  return useAcaoProgresso<{ respostaId: string; correta: boolean; comentario?: string }>(
    'wp_revisar_resposta',
    ({ respostaId, correta, comentario }) => ({
      p_resposta_id: respostaId,
      p_correta: correta,
      p_comentario: comentario ?? null,
    }),
  )
}
