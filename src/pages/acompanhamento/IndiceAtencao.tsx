import { useMemo, useState, type Dispatch, type SetStateAction } from 'react'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'
import {
  Search, ArrowUpDown, ArrowUp, ArrowDown, AlertTriangle, Copy, Check, Star, X, Ban, CheckCircle2, ChevronDown, FileText,
  PauseCircle, Mail, MailX, Users, Lock, WifiOff, Clock,
} from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { usePainelProfessores, type PainelProfessor } from '@/hooks/usePainelProfessores'
import { useRegistrarMensagem, type EstagioNum } from '@/hooks/usePendencias'
import { useProblemasAbertos, type ProfessorComProblema } from '@/hooks/useObservacoes'
import { ESTAGIO, ORDEM_ESTAGIOS, mensagemDoEstagio } from '@/lib/centralPendencias'
import { scoreVisual } from '@/lib/score'
import { SCORE_BUCKETS, bucketFor } from '@/hooks/useDashboardGeral'
import { NIVEIS_ORDEM, nivelInfo, INFORME_JANELA, REINCIDENCIA_MIN } from '@/lib/prioridade'
import { baixarXlsx, diaXlsx, type LinhaXlsx } from '@/lib/exportarXlsx'
import { BotaoExportar } from '@/components/acompanhamento/BotaoExportar'
import { useFiltrosFavoritos } from '@/hooks/useFiltrosFavoritos'
import { useGrupos } from '@/hooks/useGrupos'
import { useAuth } from '@/contexts/AuthContext'
import { canEdit } from '@/lib/permissions'
import { cn } from '@/lib/utils'
import { useCanView } from '@/hooks/usePagePermissions'
import { PainelEmail } from '@/components/acompanhamento/PainelEmail'
import {
  useEmailCarencia, textoCarencia, motivoCarencia, liberaCarencia, REGRA_CARENCIA,
  CARENCIA_EMAIL_DIAS, CARENCIA_REUNIAO_DIAS, type CarenciaEmail,
} from '@/hooks/useEnviarEmailMassa'

// ─────────────────────────────────────────────────────────────────────────────
// Índice de atenção — a aba principal de Acompanhamento. Centro operacional da
// coordenação: cards de resumo, filtros, o índice (antes "Índice de
// Prioridade" — o nome colidia com a prioridade dos incidentes), agrupamento,
// favoritos e as ações de mensagem de pendência.
//
// Desde 2026-09 é também daqui que sai e-mail: a antiga página /emails
// repetia esta mesma lista com os mesmos filtros. Marca os professores, abre o
// painel lateral e envia. Quem teve reunião nos últimos 30 dias ou recebeu
// e-mail nos últimos 15 não pode ser marcado (carência — migrations 20260787 e
// 20260813), e isso fica explícito em três
// lugares: a faixa "Quem pode receber e-mail" (que também filtra), a coluna
// E-mail de cada linha e o painel de envio.
//
// Régua de pendência: a do King (1 Lembrete · 2 Bloqueio · 3 Reunião), a mesma
// da aba Pendências. A régua local 6/9/12 foi aposentada; "Marcar enviada" grava
// no registro do King, então a mensagem aparece nas duas abas.
// ─────────────────────────────────────────────────────────────────────────────

// "Acompanhamento" aqui = reunião com a coordenação marcada como REALIZADA.
// A janela acompanha a cadência mínima de 30 dias do portal de agendamento.
const RECENTE_DIAS = 30
// Cores do "último acomp.": a partir de uma cadência mensal, atrasar meio ciclo
// já pede atenção; um ciclo inteiro perdido é alerta.
const SEM_REUNIAO_ATENCAO = 45
const SEM_REUNIAO_ALERTA  = 60
const N_COLUNAS = 9
const SEM_CARENCIA = new Map<string, CarenciaEmail>()

type SituacaoEmail = 'pode' | 'nao_pode' | 'sem'

function situacaoEmail(r: PainelProfessor, carencia: Map<string, CarenciaEmail>): SituacaoEmail {
  if (!r.email) return 'sem'
  return carencia.has(r.professor_id) ? 'nao_pode' : 'pode'
}

type QuickId = 'todos' | 'critica' | 'score_baixo' | 'pendencias' | 'bloqueados' | 'acompanhamento' | 'informes'
type OrdenarPor = 'prioridade' | 'score' | 'pendencias' | 'dias' | 'ultimo' | 'nome'
type AgruparPor = 'nenhum' | 'nivel' | 'coordenador' | 'silStatus'

interface Filtros {
  busca: string
  quick: QuickId
  grupoId: string        // 'todos' | grupo id
  nivel: string          // 'todos' | NivelPrioridadeId
  faixaScore: string     // 'todos' | rótulo de bucket
  minPendencias: string  // '0' = qualquer
  minDias: string        // '0' = qualquer
  silStatus: string      // 'todos' | 'sem' | '1' | '2' | '3' (estágio do King)
  bloqueado: string      // 'todos' | 'sim' | 'nao'
  recente: string        // 'todos' | 'com' (≤30d) | 'sem' (30+ d) | '7' | '14' | '60' | 'nunca'
  email: string          // 'todos' | SituacaoEmail — quem pode receber e-mail agora
  ordenarPor: OrdenarPor
  ordemDir: 'asc' | 'desc'
  agrupar: AgruparPor
}

const FILTROS_PADRAO: Filtros = {
  busca: '', quick: 'todos', grupoId: 'todos', nivel: 'todos', faixaScore: 'todos',
  minPendencias: '0', minDias: '0', silStatus: 'todos', bloqueado: 'todos', recente: 'todos', email: 'todos',
  ordenarPor: 'prioridade', ordemDir: 'desc', agrupar: 'nenhum',
}

const QUICK_PRED: Record<QuickId, (r: PainelProfessor) => boolean> = {
  todos:          () => true,
  critica:        r => r.nivel.id === 'critica',
  score_baixo:    r => r.score_atual != null && r.score_atual < 600,
  pendencias:     r => r.aulas_pendentes_qtd > 0,
  bloqueados:     r => r.elegivel_alocacao === false,
  acompanhamento: r => r.estagio != null,
  informes:       r => r.informes_recentes > 0,
}

const MIN_PEND_OPTS = [
  { value: '0', label: 'Qualquer' }, { value: '1', label: '≥ 1' },
  { value: '3', label: '≥ 3' }, { value: '5', label: '≥ 5' }, { value: '10', label: '≥ 10' },
]
// Cortes nos dias em que a régua do King muda de estágio (2, 3, 5).
const MIN_DIAS_OPTS = [
  { value: '0', label: 'Qualquer' }, { value: '2', label: '≥ 2 dias' },
  { value: '3', label: '≥ 3 dias' }, { value: '5', label: '≥ 5 dias' }, { value: '10', label: '≥ 10 dias' },
]
const SIL_OPTS = [
  { value: 'todos', label: 'Qualquer' }, { value: 'sem', label: 'Sem pendência' },
  ...ORDEM_ESTAGIOS.map(n => ({ value: String(n), label: `${n}. ${ESTAGIO[n].titulo}` })),
]
const NIVEL_OPTS = NIVEIS_ORDEM.map(id => ({ value: id, label: nivelInfo(id).label }))
const BLOQ_OPTS = [
  { value: 'todos', label: 'Bloqueio: todos' }, { value: 'sim', label: 'Bloqueados' }, { value: 'nao', label: 'Não bloqueados' },
]
const RECENTE_OPTS = [
  { value: 'todos', label: 'Reunião: qualquer' },
  { value: 'com', label: `Reunião ≤ ${RECENTE_DIAS}d` },
  { value: '7', label: 'Sem reunião há 7+ dias' },
  { value: '14', label: 'Sem reunião há 14+ dias' },
  { value: 'sem', label: `Sem reunião há ${RECENTE_DIAS}+ dias` },
  { value: '60', label: 'Sem reunião há 60+ dias' },
  { value: 'nunca', label: 'Nunca teve reunião' },
]
/** Favoritos salvos antes da régua única usavam os estágios locais. */
const ESTAGIO_LEGADO: Record<string, string> = { alerta: '1', aviso_saida: '2', reuniao: '3' }

function dataCurta(iso: string | null): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit' })
}

/** Cor da data do último acompanhamento conforme o tempo sem reunião. */
function semReuniaoCls(dias: number | null): string {
  if (dias == null) return 'text-ink-muted'
  if (dias >= SEM_REUNIAO_ALERTA)  return 'text-urg-highFg font-medium'
  if (dias >= SEM_REUNIAO_ATENCAO) return 'text-urg-medFg font-medium'
  return 'text-ink-muted'
}

// ─── Filtro + ordenação + agrupamento ─────────────────────────────────────────

function aplicarFiltros(rows: PainelProfessor[], f: Filtros): PainelProfessor[] {
  const termo = f.busca.trim().toLowerCase()
  const minP = Number(f.minPendencias) || 0
  const minD = Number(f.minDias) || 0
  const limiteRecente = Date.now() - RECENTE_DIAS * 86_400_000

  return rows.filter(r => {
    if (!QUICK_PRED[f.quick](r)) return false
    if (termo && !r.nome.toLowerCase().includes(termo)) return false
    if (f.grupoId !== 'todos' && r.grupo_id !== f.grupoId) return false
    if (f.nivel !== 'todos' && r.nivel.id !== f.nivel) return false
    if (f.faixaScore !== 'todos') {
      if (r.score_atual == null || bucketFor(r.score_atual)?.label !== f.faixaScore) return false
    }
    if (r.aulas_pendentes_qtd < minP) return false
    if (r.dias_pendente < minD) return false
    if (f.silStatus !== 'todos') {
      const alvo = ESTAGIO_LEGADO[f.silStatus] ?? f.silStatus
      if (alvo === 'sem') { if (r.estagio != null) return false }
      else if (String(r.estagio) !== alvo) return false
    }
    if (f.bloqueado === 'sim' && r.elegivel_alocacao !== false) return false
    if (f.bloqueado === 'nao' && r.elegivel_alocacao === false) return false
    if (f.recente === 'com' || f.recente === 'sem') {
      const recente = r.data_ultima_reuniao != null &&
        new Date(r.data_ultima_reuniao).getTime() >= limiteRecente
      if (f.recente === 'com' && !recente) return false
      if (f.recente === 'sem' && recente) return false
    } else if (f.recente === 'nunca') {
      if (r.dias_sem_reuniao != null) return false
    } else if (f.recente !== 'todos') {
      // Cortes vindos da antiga tela de e-mails: "sem reunião há N+ dias".
      if ((r.dias_sem_reuniao ?? Number.POSITIVE_INFINITY) < Number(f.recente)) return false
    }
    return true
  })
}

function valorOrdem(r: PainelProfessor, campo: OrdenarPor): number {
  switch (campo) {
    case 'score':      return r.score_atual ?? -1
    case 'pendencias': return r.aulas_pendentes_qtd
    case 'dias':       return r.dias_pendente
    // Quem nunca reuniu vale 0 ⇒ em ordem crescente encabeça a lista, junto com
    // os acompanhamentos mais antigos. É o que se quer ver primeiro.
    case 'ultimo':     return r.data_ultima_reuniao ? new Date(r.data_ultima_reuniao).getTime() : 0
    default:           return r.prioridade
  }
}

function ordenar(rows: PainelProfessor[], campo: OrdenarPor, dir: 'asc' | 'desc'): PainelProfessor[] {
  const mul = dir === 'asc' ? 1 : -1
  return [...rows].sort((a, b) => {
    if (campo === 'nome') return a.nome.localeCompare(b.nome) * mul
    const diff = valorOrdem(a, campo) - valorOrdem(b, campo)
    return diff !== 0 ? diff * mul : a.nome.localeCompare(b.nome)
  })
}

interface Grupo { chave: string; label: string; ordem: number; rows: PainelProfessor[] }

function construirGrupos(rows: PainelProfessor[], modo: AgruparPor): Grupo[] {
  if (modo === 'nenhum') return [{ chave: '', label: '', ordem: 0, rows }]
  const mapa = new Map<string, Grupo>()
  for (const r of rows) {
    let chave: string, label: string, ordem: number
    if (modo === 'nivel') {
      chave = r.nivel.id; label = r.nivel.label; ordem = 10 - r.nivel.ordem  // crítica primeiro
    } else if (modo === 'coordenador') {
      chave = r.coordenador_nome ?? '—'; label = r.coordenador_nome ?? 'Sem coordenador'; ordem = 0
    } else {
      if (r.estagio) { chave = String(r.estagio); label = `${r.estagio}. ${ESTAGIO[r.estagio].titulo}`; ordem = r.estagio }
      else { chave = 'sem'; label = 'Sem pendência'; ordem = 99 }
    }
    const g = mapa.get(chave) ?? { chave, label, ordem, rows: [] }
    g.rows.push(r)
    mapa.set(chave, g)
  }
  return [...mapa.values()].sort((a, b) => a.ordem - b.ordem || a.label.localeCompare(b.label))
}

// ─── Exportar Excel ───────────────────────────────────────────────────────────

/** Os filtros ativos com os nomes da tela, para a aba "Sobre" da planilha. */
function descreverFiltros(f: Filtros, nomeGrupo: string | undefined, rotuloCard: string | undefined): string[] {
  const rotulo = (opts: { value: string; label: string }[], v: string) => opts.find(o => o.value === v)?.label ?? v
  const out: string[] = []
  if (f.quick !== 'todos') out.push(`Card: ${rotuloCard ?? f.quick}`)
  if (f.busca.trim()) out.push(`Busca: "${f.busca.trim()}"`)
  if (f.grupoId !== 'todos') out.push(`Coordenação: ${nomeGrupo ?? f.grupoId}`)
  if (f.nivel !== 'todos') out.push(`Atenção: ${rotulo(NIVEL_OPTS, f.nivel)}`)
  if (f.faixaScore !== 'todos') out.push(`Faixa de score: ${f.faixaScore}`)
  if (f.minPendencias !== '0') out.push(`Pendências: ${rotulo(MIN_PEND_OPTS, f.minPendencias)}`)
  if (f.minDias !== '0') out.push(`Dias: ${rotulo(MIN_DIAS_OPTS, f.minDias)}`)
  if (f.silStatus !== 'todos') out.push(`Estágio: ${rotulo(SIL_OPTS, ESTAGIO_LEGADO[f.silStatus] ?? f.silStatus)}`)
  if (f.bloqueado !== 'todos') out.push(rotulo(BLOQ_OPTS, f.bloqueado))
  if (f.recente !== 'todos') out.push(rotulo(RECENTE_OPTS, f.recente))
  if (f.email !== 'todos') out.push(`E-mail: ${FAIXA_EMAIL.find(e => e.id === f.email)?.label ?? f.email}`)
  return out
}

/** Uma linha da planilha. `carencia` só vem para quem pode enviar e-mail — os outros não veem as colunas de e-mail na tela. */
function linhaXlsx(r: PainelProfessor, carencia: Map<string, CarenciaEmail> | null): LinhaXlsx {
  const c = carencia?.get(r.professor_id)
  return {
    Professor: r.nome,
    Coordenação: r.grupo_nome,
    Coordenador: r.coordenador_nome,
    ...(carencia && {
      'E-mail': r.email,
      'Pode receber e-mail': !r.email ? 'Sem e-mail' : c ? `Não (${motivoCarencia(c)})` : 'Sim',
      'E-mail libera em': !c ? null : c.libera_em ? diaXlsx(c.libera_em) : 'Ao concluir a trilha',
    }),
    Score: r.score_atual,
    'Faixa de score': r.score_atual != null ? bucketFor(r.score_atual)?.label : null,
    'Aulas pendentes': r.aulas_pendentes_qtd,
    'Dias sem lançar': r.dias_pendente,
    Atenção: r.nivel.label,
    'Índice de atenção (pontos)': Math.round(r.prioridade),
    'Estágio da régua': r.estagio ? `${r.estagio}. ${ESTAGIO[r.estagio].titulo}` : 'Sem pendência',
    'Mensagem do estágio enviada': r.estagio ? r.contatado : null,
    Regularizou: r.regularizado,
    'Agenda bloqueada': r.agenda_bloqueada,
    'Bloqueado p/ novos alunos': r.elegivel_alocacao === false,
    'Avaliar Mês de Análise': r.estagio === 3 && !r.regularizado,
    'Último acompanhamento': r.data_ultima_reuniao ? diaXlsx(r.data_ultima_reuniao) : 'nunca',
    'Dias sem reunião': r.dias_sem_reuniao,
    [`Informes (${INFORME_JANELA}d)`]: r.informes_recentes,
    'Informe reincidente': r.informe_reincidente,
    'Pausa vencida (dias)': r.pausa_vencida_dias,
  }
}

const DEFINICOES_XLSX: [string, string][] = [
  ['Quem entra', 'Professores ativos, mais os pausados cujo contato de encerramento da pausa venceu.'],
  ['Atenção', 'Índice de atenção: score baixo + aulas pendentes (quantidade × dias) + informes recentes. Maior = mais urgente.'],
  ['Dias sem lançar', 'Dias corridos desde a aula pendente mais antiga.'],
  ['Estágio da régua', 'Régua do King: 2 dias = Lembrete · 3–4 dias = Bloqueio · 5+ dias = Reunião.'],
  ['Último acompanhamento', 'Última reunião com a coordenação marcada como realizada. "nunca" = nenhuma registrada.'],
  [`Informes (${INFORME_JANELA}d)`, `Informes dos últimos ${INFORME_JANELA} dias. Reincidente = ${REINCIDENCIA_MIN} ou mais na mesma categoria.`],
]

// ─── Página ───────────────────────────────────────────────────────────────────

export function IndiceAtencao() {
  const { profile } = useAuth()
  const podeAgir = canEdit(profile)
  const { canView } = useCanView()
  // E-mail herda a permissão da antiga página /emails + o cargo que pode enviar.
  const podeEmail = canView('emails') && (canEdit(profile) || profile?.is_lider === true)
  const [selecionados, setSelecionados] = useState<Set<string>>(new Set())
  const [painelEmail, setPainelEmail] = useState(false)
  const { data: rows = [], isLoading, reguaIndisponivel } = usePainelProfessores()
  const { data: carencia = SEM_CARENCIA } = useEmailCarencia(podeEmail)
  const { data: grupos = [] } = useGrupos()
  const { favoritos, adicionar, remover } = useFiltrosFavoritos<Filtros>(profile?.id)

  const [f, setF] = useState<Filtros>(FILTROS_PADRAO)

  const cards = useMemo(() => {
    const totalAulas = rows.reduce((a, r) => a + r.aulas_pendentes_qtd, 0)
    return [
      { id: 'todos'          as QuickId, label: 'Professores',            valor: rows.length,                                                    tone: 'neutral' as const },
      { id: 'critica'        as QuickId, label: 'Atenção crítica',        valor: rows.filter(QUICK_PRED.critica).length,                          tone: 'high'    as const },
      { id: 'score_baixo'    as QuickId, label: 'Score baixo (<600)',     valor: rows.filter(QUICK_PRED.score_baixo).length,                      tone: 'med'     as const },
      { id: 'pendencias'     as QuickId, label: 'Com pendências',         valor: rows.filter(QUICK_PRED.pendencias).length,                       tone: 'med'     as const },
      { id: undefined,                   label: 'Aulas pendentes (total)', valor: totalAulas,                                                     tone: 'neutral' as const },
      { id: 'bloqueados'     as QuickId, label: 'Bloqueados p/ alunos',   valor: rows.filter(QUICK_PRED.bloqueados).length,                       tone: 'high'    as const },
      { id: 'acompanhamento' as QuickId, label: 'Na régua de pendência',  valor: rows.filter(QUICK_PRED.acompanhamento).length,                   tone: 'neutral' as const },
      { id: 'informes'       as QuickId, label: `Com informes (${INFORME_JANELA}d)`, valor: rows.filter(QUICK_PRED.informes).length,               tone: 'med'     as const },
    ]
  }, [rows])

  // O filtro de e-mail fica fora do aplicarFiltros porque depende da carência e
  // porque a faixa de resumo conta as três situações sobre o resto do filtro.
  const filtradosBase = useMemo(() => aplicarFiltros(rows, f), [rows, f])
  const contagemEmail = useMemo(() => {
    const n: Record<SituacaoEmail, number> = { pode: 0, nao_pode: 0, sem: 0 }
    for (const r of filtradosBase) n[situacaoEmail(r, carencia)]++
    return n
  }, [filtradosBase, carencia])
  const filtroEmail = podeEmail && f.email !== 'todos' ? f.email as SituacaoEmail : null
  const filtrados = useMemo(
    () => filtroEmail ? filtradosBase.filter(r => situacaoEmail(r, carencia) === filtroEmail) : filtradosBase,
    [filtradosBase, filtroEmail, carencia],
  )
  const ordenados = useMemo(() => ordenar(filtrados, f.ordenarPor, f.ordemDir), [filtrados, f.ordenarPor, f.ordemDir])
  const gruposLista = useMemo(() => construirGrupos(ordenados, f.agrupar), [ordenados, f.agrupar])

  const filtrosAtivos = JSON.stringify(f) !== JSON.stringify(FILTROS_PADRAO)
  const nColunas = N_COLUNAS + (podeEmail ? 2 : 0)   // + caixinha + coluna E-mail

  // Seleção para e-mail: opera no filtro inteiro, não só no que está na tela.
  // Apto = tem e-mail e não está em carência (reunião em 30 dias, e-mail em 15).
  const porId = useMemo(() => new Map(rows.map(r => [r.professor_id, r])), [rows])
  const filtradosAptos = useMemo(
    () => ordenados.filter(r => !!r.email && !carencia.has(r.professor_id)),
    [ordenados, carencia],
  )
  const destinatarios = useMemo(
    () => [...selecionados].map(id => porId.get(id))
      .filter((r): r is PainelProfessor => !!r && !!r.email && !carencia.has(r.professor_id)),
    [selecionados, porId, carencia],
  )
  // Marcado antes de a carência carregar (ou recém-enviado): fica de fora do envio.
  const selEmCarencia = useMemo(
    () => [...selecionados].filter(id => !!porId.get(id)?.email && carencia.has(id)).length,
    [selecionados, porId, carencia],
  )
  const selSemEmail = selecionados.size - destinatarios.length - selEmCarencia
  function alternarSelecao(id: string) {
    setSelecionados(s => {
      const n = new Set(s)
      if (n.has(id)) n.delete(id); else n.add(id)
      return n
    })
  }
  function selecionarFiltrados() {
    setSelecionados(s => new Set([...s, ...filtradosAptos.map(r => r.professor_id)]))
  }

  function salvarFavorito() {
    const nome = window.prompt('Nome do filtro favorito:')
    if (nome && nome.trim()) {
      adicionar(nome, f)
      toast.success('Filtro salvo.')
    }
  }

  // Exporta o que a tabela mostra: filtro e ordem da tela, sem o agrupamento.
  async function exportar() {
    const filtros = descreverFiltros(f, grupos.find(g => g.id === f.grupoId)?.nome, cards.find(c => c.id === f.quick)?.label)
    await baixarXlsx({
      arquivo: 'indice-de-atencao',
      aba: 'Índice de atenção',
      linhas: ordenados.map(r => linhaXlsx(r, podeEmail ? carencia : null)),
      sobre: [
        ['Tela', 'Acompanhamento › Índice de atenção'],
        ['Linhas', `${ordenados.length} de ${rows.length} professores, na ordem da tela`],
        ...(filtros.length ? filtros : ['nenhum']).map((t): [string, string] => ['Filtro', t]),
        ...DEFINICOES_XLSX,
      ],
    })
  }

  return (
    <div className="space-y-5">
      <p className="text-[13px] text-ink-muted -mt-1">
        Painel de gestão dos professores — ordenado automaticamente pelos casos que pedem mais atenção.
        Pendências e estágio vêm da régua do King, a mesma da aba Pendências.
      </p>

      {reguaIndisponivel && (
        <div className="flex items-start gap-2.5 rounded-lg border border-aviso-warnBd bg-aviso-warnBg px-3.5 py-2.5">
          <WifiOff className="h-4 w-4 flex-shrink-0 mt-0.5 text-aviso-warnFg" />
          <p className="text-[12.5px] leading-snug text-aviso-warnFg">
            A régua de pendências do King não respondeu agora. As pendências mostradas são a última contagem do
            sync, sem estágio — e as mensagens não podem ser registradas até a régua voltar.
          </p>
        </div>
      )}

      {/* ── 1. Cards de resumo ── */}
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-8">
        {cards.map((c, i) => (
          <CardResumo
            key={i}
            label={c.label}
            valor={c.valor}
            tone={c.tone}
            ativo={c.id != null && f.quick === c.id}
            onClick={c.id != null ? () => setF(s => ({ ...s, quick: s.quick === c.id ? 'todos' : c.id! })) : undefined}
          />
        ))}
      </div>

      {/* ── 2. Filtros ── */}
      <div className="card-surface p-3 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-full sm:w-60">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-ink-muted" />
            <Input
              placeholder="Buscar professor…"
              value={f.busca}
              onChange={e => setF(s => ({ ...s, busca: e.target.value }))}
              className="pl-9 h-9 bg-surface-canvas border-line"
            />
          </div>

          <FiltroSelect
            valor={f.grupoId}
            onChange={v => setF(s => ({ ...s, grupoId: v }))}
            placeholder="Coordenação"
            opcoes={[{ value: 'todos', label: 'Todas as coordenações' }, ...grupos.map(g => ({ value: g.id, label: g.nome }))]}
          />
          <FiltroSelect
            valor={f.nivel}
            onChange={v => setF(s => ({ ...s, nivel: v }))}
            opcoes={[{ value: 'todos', label: 'Toda atenção' }, ...NIVEL_OPTS]}
          />
          <FiltroSelect
            valor={f.faixaScore}
            onChange={v => setF(s => ({ ...s, faixaScore: v }))}
            opcoes={[{ value: 'todos', label: 'Toda faixa de score' }, ...SCORE_BUCKETS.map(b => ({ value: b.label, label: b.label }))]}
          />
          <FiltroSelect valor={f.minPendencias} onChange={v => setF(s => ({ ...s, minPendencias: v }))} opcoes={MIN_PEND_OPTS} prefixo="Pendências" />
          <FiltroSelect valor={f.minDias} onChange={v => setF(s => ({ ...s, minDias: v }))} opcoes={MIN_DIAS_OPTS} prefixo="Dias" />
          <FiltroSelect valor={ESTAGIO_LEGADO[f.silStatus] ?? f.silStatus} onChange={v => setF(s => ({ ...s, silStatus: v }))} opcoes={SIL_OPTS} prefixo="Estágio" />
          <FiltroSelect valor={f.bloqueado} onChange={v => setF(s => ({ ...s, bloqueado: v }))} opcoes={BLOQ_OPTS} />
          <FiltroSelect valor={f.recente} onChange={v => setF(s => ({ ...s, recente: v }))} opcoes={RECENTE_OPTS} />
          <FiltroSelect
            valor={f.agrupar}
            onChange={v => setF(s => ({ ...s, agrupar: v as AgruparPor }))}
            opcoes={[
              { value: 'nenhum', label: 'Sem agrupamento' },
              { value: 'nivel', label: 'Agrupar: atenção' },
              { value: 'coordenador', label: 'Agrupar: coordenador' },
              { value: 'silStatus', label: 'Agrupar: estágio' },
            ]}
          />

          {filtrosAtivos && (
            <button
              onClick={() => setF(FILTROS_PADRAO)}
              className="btn-press inline-flex items-center gap-1 rounded-md px-2.5 h-9 text-[12px] font-medium text-ink-secondary hover:text-ink hover:bg-surface-subtle transition-colors"
            >
              <X className="h-3.5 w-3.5" /> Limpar
            </button>
          )}
        </div>

        {/* Favoritos */}
        <div className="flex flex-wrap items-center gap-1.5 border-t border-line-soft pt-2.5">
          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-ink-muted uppercase tracking-wide">
            <Star className="h-3 w-3" /> Favoritos
          </span>
          {favoritos.length === 0 && (
            <span className="text-[12px] text-ink-subtle">nenhum salvo</span>
          )}
          {favoritos.map(fav => (
            <span key={fav.id} className="inline-flex items-center rounded-full bg-surface-subtle text-ink-secondary text-[11.5px] font-medium overflow-hidden">
              <button onClick={() => setF({ ...FILTROS_PADRAO, ...fav.filtros })} className="btn-press pl-2.5 pr-1 py-1 hover:text-ink transition-colors">
                {fav.nome}
              </button>
              <button onClick={() => remover(fav.id)} className="btn-press pr-2 pl-0.5 py-1 text-ink-muted hover:text-urg-highFg transition-colors" aria-label="Remover favorito">
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
          <button
            onClick={salvarFavorito}
            disabled={!filtrosAtivos}
            className="btn-press inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11.5px] font-medium text-accentBlue hover:bg-accentBlue-soft transition-colors disabled:opacity-40 disabled:hover:bg-transparent"
          >
            + Salvar filtro atual
          </button>
        </div>
      </div>

      {/* Quem pode receber e-mail agora (reunião em 30 dias, e-mail em 15) — também filtra */}
      {podeEmail && (
        <FaixaEmail
          contagem={contagemEmail}
          ativo={filtroEmail}
          onFiltrar={sit => setF(prev => ({ ...prev, email: prev.email === sit ? 'todos' : sit }))}
        />
      )}

      {/* Meta + seleção para e-mail */}
      <div className="flex flex-wrap items-center gap-2 -mt-1">
        <p className="text-[12px] text-ink-muted tabular-nums mr-auto">
          {ordenados.length} de {rows.length} professores
        </p>
        <BotaoExportar total={isLoading ? 0 : ordenados.length} onExportar={exportar} className="py-1 text-[12px]" />
        {podeEmail && (
          <>
            <button
              type="button"
              onClick={selecionarFiltrados}
              disabled={filtradosAptos.length === 0}
              className="btn-press inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[12px] font-medium text-ink-secondary bg-surface-subtle hover:text-ink transition-colors disabled:opacity-40"
            >
              <Users className="h-3.5 w-3.5" />
              Selecionar os {filtradosAptos.length} que podem receber
            </button>
            {selecionados.size > 0 && (
              <button
                type="button"
                onClick={() => setSelecionados(new Set())}
                className="btn-press inline-flex items-center gap-1 rounded-full px-3 py-1 text-[12px] font-medium text-ink-secondary hover:text-ink hover:bg-surface-subtle transition-colors"
              >
                <X className="h-3.5 w-3.5" /> Limpar seleção ({selecionados.size})
              </button>
            )}
            <button
              type="button"
              onClick={() => setPainelEmail(true)}
              disabled={selecionados.size === 0}
              className="btn-press inline-flex items-center gap-1.5 rounded-full px-3.5 py-1 text-[12px] font-medium bg-accentBlue text-white hover:bg-accentBlue-hov transition-colors disabled:opacity-40"
            >
              <Mail className="h-3.5 w-3.5" />
              Enviar e-mail{selecionados.size > 0 ? ` (${destinatarios.length})` : ''}
            </button>
          </>
        )}
      </div>

      {/* ── 3. Tabela ── */}
      <div className="card-surface overflow-x-auto">
        <table className={cn('w-full text-[13px]', podeEmail ? 'min-w-[1100px]' : 'min-w-[980px]')}>
          <thead>
            <tr className="border-b border-line text-left text-[11px] text-ink-muted uppercase tracking-wide">
              {podeEmail && (
                <th className="px-3 py-2.5 w-9">
                  <input
                    type="checkbox"
                    aria-label="Selecionar todos os filtrados que podem receber e-mail"
                    checked={filtradosAptos.length > 0 && filtradosAptos.every(r => selecionados.has(r.professor_id))}
                    onChange={e => (e.target.checked ? selecionarFiltrados() : setSelecionados(new Set()))}
                    className="h-4 w-4 rounded border-line align-middle"
                    style={{ accentColor: 'var(--accent-blue)' }}
                  />
                </th>
              )}
              <SortHeader label="Professor"   campo="nome"       f={f} setF={setF} />
              {podeEmail && (
                <th className="px-3 py-2.5 font-medium" title={REGRA_CARENCIA}>E-mail</th>
              )}
              <SortHeader label="Score"        campo="score"      f={f} setF={setF} align="center" numeric />
              <SortHeader label="Pendências"   campo="pendencias" f={f} setF={setF} align="center" numeric />
              <SortHeader label="Dias"         campo="dias"       f={f} setF={setF} align="center" numeric />
              <SortHeader label="Atenção"      campo="prioridade" f={f} setF={setF} numeric />
              <th className="px-3 py-2.5 font-medium">Coordenador</th>
              <SortHeader
                label="Último acomp." campo="ultimo" f={f} setF={setF} numeric
                title="Data da última reunião com a coordenação marcada como realizada."
              />
              <th className="px-3 py-2.5 font-medium">Status</th>
              <th className="px-3 py-2.5 font-medium text-right">Ações</th>
            </tr>
          </thead>

          {isLoading ? (
            <tbody><SkeletonRows /></tbody>
          ) : ordenados.length === 0 ? (
            <tbody>
              <tr>
                <td colSpan={nColunas}>
                  <div className="flex flex-col items-center justify-center gap-2 py-14 text-center">
                    <CheckCircle2 className="h-7 w-7 text-urg-lowFg" />
                    <p className="text-[13px] text-ink-secondary font-medium">Nenhum professor neste filtro.</p>
                    <p className="text-[12px] text-ink-muted">Ajuste a busca ou os filtros acima.</p>
                  </div>
                </td>
              </tr>
            </tbody>
          ) : (
            gruposLista.map(g => (
              <tbody key={g.chave || 'todos'}>
                {f.agrupar !== 'nenhum' && (
                  <tr className="bg-surface-subtle/60">
                    <td colSpan={nColunas} className="px-3 py-1.5 text-[11px] font-semibold text-ink-secondary uppercase tracking-wide">
                      {g.label} <span className="text-ink-muted tabular-nums font-normal">· {g.rows.length}</span>
                    </td>
                  </tr>
                )}
                {g.rows.map(r => (
                  <PainelRow
                    key={r.professor_id}
                    r={r}
                    podeAgir={podeAgir}
                    selecao={podeEmail ? {
                      marcado: selecionados.has(r.professor_id),
                      alternar: () => alternarSelecao(r.professor_id),
                      carencia: carencia.get(r.professor_id),
                    } : undefined}
                  />
                ))}
              </tbody>
            ))
          )}
        </table>
      </div>

      {/* ── 4. Contexto secundário (recolhível) ── */}
      <ContextoSecundario />

      {podeEmail && (
        <PainelEmail
          aberto={painelEmail}
          onFechar={() => setPainelEmail(false)}
          destinatarios={destinatarios}
          semEmail={selSemEmail}
          emCarencia={selEmCarencia}
          onEnviado={() => setSelecionados(new Set())}
        />
      )}
    </div>
  )
}

// ─── Contexto secundário: problemas abertos ─────────────────────────────────────
// O gráfico "Pendências por semana" saiu com a régua local (vinha do snapshot
// semanal dela). A evolução de cada professor está na aba Pendências do King.

function ContextoSecundario() {
  const [aberto, setAberto] = useState(false)

  return (
    <div className="space-y-3">
      <button
        onClick={() => setAberto(v => !v)}
        className="btn-press inline-flex items-center gap-1.5 text-[12.5px] font-medium text-ink-secondary hover:text-ink transition-colors"
      >
        <ChevronDown className={cn('h-4 w-4 transition-transform', aberto && 'rotate-180')} />
        {aberto ? 'Ocultar problemas abertos' : 'Mostrar problemas abertos'}
      </button>

      {aberto && (
        <div className="max-w-md">
          <ProblemasAbertosPanel />
        </div>
      )}
    </div>
  )
}

function ProblemasAbertosPanel() {
  const { data: professores = [], isLoading } = useProblemasAbertos()
  const [expandido, setExpandido] = useState(false)
  const visiveis = expandido ? professores : professores.slice(0, 8)

  return (
    <section className="card-surface p-4 space-y-3 self-start">
      <div className="flex items-center justify-between">
        <h2 className="label-micro">Problemas abertos</h2>
        {professores.length > 0 && (
          <span className="text-[11px] text-urg-highFg font-medium tabular-nums">{professores.length}</span>
        )}
      </div>

      {isLoading ? (
        <p className="text-[12px] text-ink-muted">Carregando…</p>
      ) : professores.length === 0 ? (
        <p className="text-[12px] text-ink-muted">Nenhum professor com questão em aberto.</p>
      ) : (
        <>
          <ul className="space-y-2">
            {visiveis.map(p => <ProblemaAbertoRow key={p.professor_id} professor={p} />)}
          </ul>
          {professores.length > 8 && (
            <button onClick={() => setExpandido(v => !v)} className="btn-press text-[11px] text-accentBlue font-medium">
              {expandido ? 'Ver menos' : `+ ${professores.length - 8} mais`}
            </button>
          )}
        </>
      )}
    </section>
  )
}

function ProblemaAbertoRow({ professor }: { professor: ProfessorComProblema }) {
  return (
    <li className="pb-2 border-b border-line-soft last:border-0 last:pb-0">
      <Link to={`/professores/${professor.professor_id}`} className="text-[12.5px] text-ink font-medium hover:text-accentBlue transition-colors">
        {professor.nome}
      </Link>
      <div className="flex flex-wrap items-center gap-1.5 pt-1">
        {professor.ocorrencias_abertas > 0 && (
          <span className="inline-flex items-center rounded-full bg-urg-medBg text-urg-medFg px-2 py-0.5 text-[10.5px] font-medium tabular-nums">
            {professor.ocorrencias_abertas} ocorrência{professor.ocorrencias_abertas !== 1 ? 's' : ''}
          </span>
        )}
        {professor.incidentes_abertos > 0 && (
          <span className="inline-flex items-center rounded-full bg-urg-highBg text-urg-highFg px-2 py-0.5 text-[10.5px] font-medium tabular-nums">
            {professor.incidentes_abertos} incidente{professor.incidentes_abertos !== 1 ? 's' : ''} (Nexus)
          </span>
        )}
      </div>
    </li>
  )
}

// ─── Card de resumo ───────────────────────────────────────────────────────────

function CardResumo({ label, valor, tone, ativo, onClick }: {
  label: string; valor: number; tone: 'neutral' | 'med' | 'high'; ativo: boolean; onClick?: () => void
}) {
  const valorCls = tone === 'high' ? 'text-urg-highFg' : tone === 'med' ? 'text-urg-medFg' : 'text-ink'
  return (
    <button
      onClick={onClick}
      disabled={!onClick}
      className={cn(
        'card-surface px-3 py-2.5 text-left transition-colors',
        onClick ? 'btn-press hover:border-accentBlue/40 cursor-pointer' : 'cursor-default',
        ativo && 'border-accentBlue ring-1 ring-accentBlue/30',
      )}
    >
      <div className={cn('text-xl font-semibold tabular-nums leading-none', valorCls)}>{valor}</div>
      <div className="mt-1 text-[11px] text-ink-muted leading-tight">{label}</div>
    </button>
  )
}

// ─── Select de filtro compacto ────────────────────────────────────────────────

function FiltroSelect({ valor, onChange, opcoes, placeholder, prefixo }: {
  valor: string; onChange: (v: string) => void
  opcoes: { value: string; label: string }[]; placeholder?: string; prefixo?: string
}) {
  const sel = opcoes.find(o => o.value === valor)
  return (
    <Select value={valor} onValueChange={onChange}>
      <SelectTrigger className="h-9 w-fit min-w-[132px] bg-surface-canvas border-line text-[12.5px]">
        <SelectValue placeholder={placeholder}>
          {prefixo ? <span className="text-ink-muted">{prefixo}: <span className="text-ink">{sel?.label}</span></span> : sel?.label}
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        {opcoes.map(o => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
      </SelectContent>
    </Select>
  )
}

// ─── Cabeçalho ordenável ──────────────────────────────────────────────────────

function SortHeader({ label, campo, f, setF, align = 'left', numeric = false, title }: {
  label: string; campo: OrdenarPor; f: Filtros; setF: Dispatch<SetStateAction<Filtros>>
  align?: 'left' | 'center' | 'right'; numeric?: boolean; title?: string
}) {
  const ativo = f.ordenarPor === campo
  function toggle() {
    setF(s => ({
      ...s,
      ordenarPor: campo,
      ordemDir: s.ordenarPor === campo ? (s.ordemDir === 'asc' ? 'desc' : 'asc') : (numeric ? 'desc' : 'asc'),
    }))
  }
  return (
    <th title={title} className={cn('px-3 py-2.5 font-medium', align === 'center' && 'text-center', align === 'right' && 'text-right')}>
      <button
        onClick={toggle}
        className={cn(
          'btn-press inline-flex items-center gap-1 hover:text-ink transition-colors',
          align === 'center' && 'mx-auto', ativo && 'text-ink',
        )}
      >
        {label}
        {ativo
          ? (f.ordemDir === 'asc' ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />)
          : <ArrowUpDown className="h-3 w-3 opacity-40" />}
      </button>
    </th>
  )
}

// ─── Linha ────────────────────────────────────────────────────────────────────

function PainelRow({ r, podeAgir, selecao }: {
  r: PainelProfessor
  podeAgir: boolean
  /** Presente quando quem vê pode enviar e-mail. */
  selecao?: { marcado: boolean; alternar: () => void; carencia?: CarenciaEmail }
}) {
  const registrar = useRegistrarMensagem()
  const [copiado, setCopiado] = useState(false)
  const score = scoreVisual(r.score_atual)
  const critica = r.nivel.id === 'critica'

  const estagio: EstagioNum | null = r.estagio
  const mensagem = estagio ? mensagemDoEstagio(estagio, r.nome, r.aulas_pendentes_qtd) : ''

  async function handleCopiar() {
    try {
      await navigator.clipboard.writeText(mensagem)
      setCopiado(true)
      setTimeout(() => setCopiado(false), 1800)
      toast.success('Mensagem copiada.')
    } catch {
      toast.error('Não consegui copiar. Copie manualmente.')
    }
  }

  // Grava no registro do King (o mesmo da aba Pendências): a mensagem passa a
  // constar nas duas abas e na régua que o King usa para escalar.
  async function handleMarcar() {
    if (!estagio || r.kms_id == null) return
    try {
      await registrar.mutateAsync({ id_Professor: r.kms_id, estagio, texto: mensagem })
      toast.success(`${r.nome}: ${estagio}ª mensagem registrada.`)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Erro ao registrar mensagem.')
    }
  }

  return (
    <tr className={cn('border-b border-line-soft last:border-0 transition-colors hover:bg-surface-subtle/50', critica && 'bg-urg-highBg/20')}>
      {selecao && (
        <td className="px-3 py-2.5">
          <input
            type="checkbox"
            checked={selecao.marcado}
            disabled={(!r.email || !!selecao.carencia) && !selecao.marcado}
            onChange={selecao.alternar}
            aria-label={`Selecionar ${r.nome}`}
            title={!r.email ? 'Sem e-mail cadastrado' : selecao.carencia ? textoCarencia(selecao.carencia) : undefined}
            className="h-4 w-4 rounded border-line align-middle disabled:cursor-not-allowed"
            style={{ accentColor: 'var(--accent-blue)' }}
          />
        </td>
      )}
      {/* Professor */}
      <td className="px-3 py-2.5">
        <div className="flex items-center gap-2 flex-wrap">
          <Link to={`/professores/${r.professor_id}`} className="text-ink font-medium hover:text-accentBlue hover:underline">
            {r.nome}
          </Link>
          {estagio === 3 && !r.regularizado && (
            <span
              title="Na 3ª etapa da régua do King (Reunião) sem regularizar — avaliar Mês de Análise."
              className="inline-flex items-center gap-1 rounded-full bg-urg-highBg text-urg-highFg px-2 py-0.5 text-[10.5px] font-medium"
            >
              <AlertTriangle className="h-3 w-3" /> Mês de Análise
            </span>
          )}
          {r.informes_recentes > 0 && (
            <span
              title={
                `${r.informes_recentes} informe${r.informes_recentes > 1 ? 's' : ''} nos últimos ${INFORME_JANELA} dias` +
                (r.informe_reincidente
                  ? ' — com reincidência na mesma categoria. Pesa mais no Índice de atenção.'
                  : '. Conta como sinal no Índice de atenção.')
              }
              className={cn(
                'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-medium',
                r.informe_reincidente ? 'bg-urg-medBg text-urg-medFg' : 'bg-surface-subtle text-ink-secondary',
              )}
            >
              <FileText className="h-3 w-3" />
              {r.informes_recentes} informe{r.informes_recentes > 1 ? 's' : ''}
              {r.informe_reincidente && ' · reincide'}
            </span>
          )}
          {r.pausa_vencida_dias != null && (
            <span
              title={
                `Pausa com fim previsto em ${new Date(r.pausa_data_fim + 'T00:00:00').toLocaleDateString('pt-BR')}. ` +
                'A pausa só encerra depois do contato da coordenação — por isso o professor aparece aqui mesmo estando pausado.'
              }
              className="inline-flex items-center gap-1 rounded-full bg-urg-medBg text-urg-medFg px-2 py-0.5 text-[10.5px] font-medium"
            >
              <PauseCircle className="h-3 w-3" />
              Pausa vencida
              {r.pausa_vencida_dias > 0 && ` · ${r.pausa_vencida_dias}d`}
            </span>
          )}
        </div>
        {r.grupo_nome && <div className="text-[11px] text-ink-muted mt-0.5">{r.grupo_nome}</div>}
      </td>

      {/* E-mail: pode ou não pode receber agora (reunião em 30 dias, e-mail em 15) */}
      {selecao && (
        <td className="px-3 py-2.5 whitespace-nowrap">
          <CelulaEmail temEmail={!!r.email} carencia={selecao.carencia} />
        </td>
      )}

      {/* Score */}
      <td className="px-3 py-2.5 text-center">
        {r.score_atual != null ? (
          <span className={cn('inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums', score.tagClass)}>
            {score.label}
          </span>
        ) : <span className="text-ink-muted">—</span>}
      </td>

      {/* Pendências */}
      <td className="px-3 py-2.5 text-center tabular-nums font-medium text-ink">
        {r.aulas_pendentes_qtd > 0 ? r.aulas_pendentes_qtd : <span className="text-ink-muted font-normal">—</span>}
      </td>

      {/* Dias */}
      <td className="px-3 py-2.5 text-center">
        {r.dias_pendente > 0 ? (
          <span className={cn('tabular-nums font-semibold', estagio ? ESTAGIO[estagio].dias : 'text-ink-secondary')}>
            {r.dias_pendente}
          </span>
        ) : <span className="text-ink-muted">—</span>}
      </td>

      {/* Prioridade */}
      <td className="px-3 py-2.5">
        <span className={cn('inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium', r.nivel.tagClass)}>
          <span className={cn('h-1.5 w-1.5 rounded-full', r.nivel.dotClass)} />
          {r.nivel.label}
        </span>
      </td>

      {/* Coordenador */}
      <td className="px-3 py-2.5 text-ink-muted">{r.coordenador_nome ?? '—'}</td>

      {/* Último acompanhamento = última reunião marcada como realizada */}
      <td className="px-3 py-2.5 whitespace-nowrap">
        {r.data_ultima_reuniao == null ? (
          <span title="Nenhuma reunião com a coordenação marcada como realizada." className="text-urg-medFg font-medium">
            nunca
          </span>
        ) : (
          <span
            title={
              `Última reunião realizada em ${new Date(r.data_ultima_reuniao).toLocaleDateString('pt-BR')}` +
              (r.dias_sem_reuniao != null ? ` — há ${r.dias_sem_reuniao} dia${r.dias_sem_reuniao === 1 ? '' : 's'}.` : '.')
            }
            className={cn('tabular-nums', semReuniaoCls(r.dias_sem_reuniao))}
          >
            {dataCurta(r.data_ultima_reuniao)}
          </span>
        )}
      </td>

      {/* Status do acompanhamento + bloqueio */}
      <td className="px-3 py-2.5">
        <div className="flex flex-col items-start gap-1">
          {estagio ? (
            <span className={cn('inline-flex items-center rounded-full px-2 py-0.5 text-[10.5px] font-medium', ESTAGIO[estagio].chip)}>
              {estagio}. {ESTAGIO[estagio].titulo}
            </span>
          ) : <span className="text-[11px] text-ink-muted">Sem pendência</span>}
          <div className="flex flex-wrap items-center gap-1">
            {r.contatado && (
              <span className="inline-flex items-center gap-1 rounded-full bg-urg-lowBg text-urg-lowFg px-2 py-0.5 text-[10px] font-medium">
                <Check className="h-2.5 w-2.5" /> contatado
              </span>
            )}
            {r.regularizado && (
              <span title="Lançou o que devia — sai da régua no próximo ciclo do King." className="inline-flex items-center gap-1 rounded-full bg-urg-lowBg text-urg-lowFg px-2 py-0.5 text-[10px] font-medium">
                <CheckCircle2 className="h-2.5 w-2.5" /> regularizou
              </span>
            )}
            {r.agenda_bloqueada && (
              <span title="Agenda bloqueada pela régua do King. Liberar: aba Pendências do King." className="inline-flex items-center gap-1 rounded-full bg-urg-highBg text-urg-highFg px-2 py-0.5 text-[10px] font-medium">
                <Lock className="h-2.5 w-2.5" /> agenda bloqueada
              </span>
            )}
            {r.elegivel_alocacao === false && !r.agenda_bloqueada && (
              <span title="Bloqueado para receber novos alunos" className="inline-flex items-center gap-1 rounded-full bg-urg-highBg text-urg-highFg px-2 py-0.5 text-[10px] font-medium">
                <Ban className="h-2.5 w-2.5" /> bloqueado
              </span>
            )}
          </div>
        </div>
      </td>

      {/* Ações */}
      <td className="px-3 py-2.5">
        <div className="flex items-center justify-end gap-2">
          {estagio ? (
            <>
              <button
                onClick={handleCopiar}
                className="btn-press inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11.5px] font-medium rounded-md bg-surface-subtle text-ink-secondary hover:text-ink transition-colors"
              >
                {copiado ? <Check className="h-3.5 w-3.5 text-urg-lowFg" /> : <Copy className="h-3.5 w-3.5" />}
                {copiado ? 'Copiado' : 'Copiar'}
              </button>
              {podeAgir && !r.contatado && r.kms_id != null && (
                <button
                  onClick={handleMarcar}
                  disabled={registrar.isPending}
                  className="btn-press px-3 py-1.5 text-[11.5px] font-medium rounded-md bg-urg-lowBg text-urg-lowFg hover:opacity-80 transition-opacity disabled:opacity-50 whitespace-nowrap"
                >
                  {registrar.isPending ? 'Salvando…' : ESTAGIO[estagio].botao}
                </button>
              )}
            </>
          ) : <span className="text-ink-subtle text-[12px]">—</span>}
        </div>
      </td>
    </tr>
  )
}

// ─── E-mail: quem pode e quem não pode receber ────────────────────────────────

const FAIXA_EMAIL: {
  id: SituacaoEmail; label: string; icone: typeof CheckCircle2; cls: string; ativoCls: string; title: string
}[] = [
  {
    id: 'pode', label: 'Podem receber', icone: CheckCircle2,
    cls: 'bg-urg-lowBg text-urg-lowFg', ativoCls: 'ring-2 ring-urg-lowFg/50',
    title: `Têm e-mail, sem reunião nos últimos ${CARENCIA_REUNIAO_DIAS} dias, sem e-mail nos últimos ${CARENCIA_EMAIL_DIAS} e fora da trilha.`,
  },
  {
    id: 'nao_pode', label: 'Não podem agora', icone: Clock,
    cls: 'bg-aviso-warnBg text-aviso-warnFg', ativoCls: 'ring-2 ring-aviso-warnBd',
    title: `Tiveram reunião nos últimos ${CARENCIA_REUNIAO_DIAS} dias, receberam e-mail nos últimos ${CARENCIA_EMAIL_DIAS} ou ainda estão na trilha. A coluna E-mail mostra o motivo e quando cada um libera.`,
  },
  {
    id: 'sem', label: 'Sem e-mail', icone: MailX,
    cls: 'bg-surface-subtle text-ink-secondary', ativoCls: 'ring-2 ring-line',
    title: 'Sem e-mail cadastrado — só pelo WhatsApp.',
  },
]

function FaixaEmail({ contagem, ativo, onFiltrar }: {
  contagem: Record<SituacaoEmail, number>
  ativo: SituacaoEmail | null
  onFiltrar: (s: SituacaoEmail) => void
}) {
  return (
    <div className="card-surface flex flex-wrap items-center gap-x-4 gap-y-2 px-3.5 py-2.5 -mt-1">
      <div className="min-w-[220px] flex-1">
        <p className="flex items-center gap-1.5 text-[12.5px] font-semibold text-ink">
          <Mail className="h-3.5 w-3.5 text-accentBlue" /> Quem pode receber e-mail agora
        </p>
        <p className="text-[11.5px] text-ink-muted leading-snug">{REGRA_CARENCIA}</p>
      </div>
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filtrar por situação de e-mail">
        {FAIXA_EMAIL.map(({ id, label, icone: Icone, cls, ativoCls, title }) => (
          <button
            key={id}
            type="button"
            onClick={() => onFiltrar(id)}
            aria-pressed={ativo === id}
            title={`${title} Clique para ${ativo === id ? 'ver todos' : 'ver só estes'}.`}
            className={cn(
              'btn-press inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[12px] font-medium transition-shadow',
              cls, ativo === id && ativoCls,
            )}
          >
            <Icone className="h-3.5 w-3.5" />
            <span className="tabular-nums font-semibold">{contagem[id]}</span> {label}
          </button>
        ))}
      </div>
    </div>
  )
}

function CelulaEmail({ temEmail, carencia }: { temEmail: boolean; carencia?: CarenciaEmail }) {
  if (!temEmail) {
    return (
      <span className="inline-flex items-center gap-1 text-[11.5px] text-ink-subtle">
        <MailX className="h-3 w-3" /> Sem e-mail
      </span>
    )
  }
  if (!carencia) {
    return (
      <span className="inline-flex items-center gap-1 text-[11.5px] font-medium text-urg-lowFg">
        <CheckCircle2 className="h-3 w-3" /> Pode receber
      </span>
    )
  }
  return (
    <div title={textoCarencia(carencia)}>
      <span className="inline-flex items-center gap-1 rounded-full bg-aviso-warnBg text-aviso-warnFg px-2 py-0.5 text-[10.5px] font-medium">
        <Clock className="h-3 w-3" /> {carencia.trilha ? 'Na trilha' : 'Não pode receber'}
      </span>
      <div className="mt-0.5 text-[11px] text-ink-muted tabular-nums">
        {carencia.trilha
          ? `${carencia.trilha.feitas} de ${carencia.trilha.total} etapas`
          : motivoCarencia(carencia)} · {liberaCarencia(carencia)}
      </div>
    </div>
  )
}

function SkeletonRows() {
  return (
    <>
      {Array.from({ length: 6 }).map((_, i) => (
        <tr key={i} className="border-b border-line-soft last:border-0">
          <td className="px-3 py-3"><div className="h-4 w-44 rounded bg-surface-subtle animate-pulse" /></td>
          {Array.from({ length: 7 }).map((_, j) => (
            <td key={j} className="px-3 py-3"><div className="h-4 w-12 mx-auto rounded bg-surface-subtle animate-pulse" /></td>
          ))}
          <td className="px-3 py-3"><div className="h-7 w-32 ml-auto rounded bg-surface-subtle animate-pulse" /></td>
        </tr>
      ))}
    </>
  )
}
