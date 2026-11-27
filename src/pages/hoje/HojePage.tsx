import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  AlertTriangle, ArrowRight, CalendarDays, CheckCircle2, ClipboardList, Hourglass, Inbox, Lock,
  type LucideIcon,
} from 'lucide-react'
import { useAuth } from '@/contexts/AuthContext'
import { useCanView } from '@/hooks/usePagePermissions'
import { useAgora } from '@/hooks/useAgora'
import { useIncidentes, natureza as naturezaDe } from '@/hooks/useIncidentes'
import { usePendenciasFila } from '@/hooks/usePendencias'
import { useParaFazer } from '@/hooks/useParaFazer'
import { useReunioesPeriodo, useReunioesPendentes, isReuniaoGrupo } from '@/hooks/useReunioesDia'
import { useAgendaReunioesPeriodo, DIAS_JANELA_AGENDAMENTO } from '@/hooks/useAgendas'
import { DURACAO_GRUPO_MIN } from '@/lib/sugestaoAgenda'
import { compararPorPrioridade, estaAtrasado, estadoPrazo, normalizarPrioridade } from '@/lib/incidentePrioridade'
import { ESTAGIO } from '@/lib/centralPendencias'
import { cn } from '@/lib/utils'

// ─────────────────────────────────────────────────────────────────────────────
// Hoje — a tela de entrada. Junta, num lugar só, o que pede ação no dia:
// incidentes urgentes/atrasados, as reuniões, a régua de pendências do King e o
// resumo da Minha Área (tarefas e Mensagens do dia). Antes, ver isso tudo
// exigia abrir quatro ou cinco telas toda manhã. (O cartão de Solicitações —
// pausas e transferências — saiu em 2026-10-14, junto com a tela.)
//
// Não é um painel de números: cada card mostra os poucos itens que precisam de
// alguém agora e leva direto ao lugar de agir. Cada card só aparece (e só
// consulta o banco) para quem enxerga a tela de origem.
// ─────────────────────────────────────────────────────────────────────────────

const MAX_ITENS = 4

interface Item {
  chave: string
  texto: string
  detalhe?: string
  alerta?: boolean
  to?: string
}

function Cartao({
  titulo, icone: Icone, numero, legenda, alerta, itens, vazio, link, rotuloLink, carregando, extra,
}: {
  titulo: string
  icone: LucideIcon
  numero: number
  legenda: string
  alerta?: boolean
  itens: Item[]
  vazio: string
  link: string
  rotuloLink: string
  carregando?: boolean
  extra?: React.ReactNode
}) {
  return (
    <section className="card-surface flex flex-col gap-3 p-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="label-micro flex items-center gap-1.5"><Icone className="h-3.5 w-3.5" />{titulo}</h2>
        <Link to={link} className="btn-press inline-flex items-center gap-1 text-[11.5px] font-medium text-accentBlue hover:underline">
          {rotuloLink} <ArrowRight className="h-3 w-3" />
        </Link>
      </div>

      {carregando ? (
        <div className="space-y-2">
          <div className="h-7 w-16 animate-pulse rounded bg-surface-subtle" />
          <div className="h-4 w-full animate-pulse rounded bg-surface-subtle" />
          <div className="h-4 w-4/5 animate-pulse rounded bg-surface-subtle" />
        </div>
      ) : numero === 0 ? (
        <div className="flex flex-1 items-center gap-2 py-3 text-[13px] text-ink-muted">
          <CheckCircle2 className="h-4 w-4 flex-shrink-0 text-urg-lowFg" />{vazio}
        </div>
      ) : (
        <>
          <div className="flex items-baseline gap-2">
            <span className={cn('text-3xl font-semibold tabular-nums leading-none', alerta ? 'text-urg-critFg' : 'text-ink')}>{numero}</span>
            <span className="text-[12.5px] text-ink-secondary">{legenda}</span>
          </div>
          <ul className="divide-y divide-line-soft">
            {itens.slice(0, MAX_ITENS).map(it => {
              const corpo = (
                <>
                  <span className={cn('min-w-0 truncate text-[12.5px]', it.alerta ? 'font-medium text-ink' : 'text-ink-secondary')}>{it.texto}</span>
                  {it.detalhe && (
                    <span className={cn('flex-shrink-0 text-[11px] tabular-nums', it.alerta ? 'font-medium text-urg-critFg' : 'text-ink-muted')}>
                      {it.detalhe}
                    </span>
                  )}
                </>
              )
              return (
                <li key={it.chave}>
                  {it.to ? (
                    <Link to={it.to} className="flex items-center justify-between gap-3 py-1.5 hover:text-accentBlue">{corpo}</Link>
                  ) : (
                    <div className="flex items-center justify-between gap-3 py-1.5">{corpo}</div>
                  )}
                </li>
              )
            })}
          </ul>
          {itens.length > MAX_ITENS && (
            <p className="text-[11px] text-ink-muted">e mais {itens.length - MAX_ITENS}</p>
          )}
        </>
      )}
      {extra}
    </section>
  )
}

// ── Incidentes ──────────────────────────────────────────────────────────────

export function CardIncidentes({ meuId }: { meuId: string | null }) {
  const { data: incidentes = [], isLoading } = useIncidentes()
  const agora = useAgora()
  const fila = incidentes.filter(i => naturezaDe(i) === 'desafio' && !i.resolved)
  const pedemAcao = fila
    .filter(i => estaAtrasado(i, agora) || normalizarPrioridade(i.urgency) === 'Urgente')
    .sort((a, b) => compararPorPrioridade(a, b, agora))
  const meus = pedemAcao.filter(i => i.responsavel_id === meuId || i.assumido_por === meuId).length
  const informesNovos = incidentes.filter(i => naturezaDe(i) === 'informe' && !i.ciente_em).length

  return (
    <Cartao
      titulo="Incidentes" icone={AlertTriangle} carregando={isLoading}
      numero={pedemAcao.length}
      legenda={`urgentes ou atrasados${meus ? ` · ${meus} com você` : ''}`}
      alerta
      vazio="Nenhum chamado urgente ou atrasado."
      link="/incidentes" rotuloLink="Abrir a fila"
      itens={pedemAcao.map(i => ({
        chave: i.id,
        texto: `${normalizarPrioridade(i.urgency) === 'Urgente' ? 'Urgente · ' : ''}${i.teacher_name} — ${i.problem_type}`,
        detalhe: estadoPrazo(i, agora)?.rotulo,
        alerta: estaAtrasado(i, agora),
        to: `/incidentes?incidente=${i.id}`,
      }))}
      extra={informesNovos > 0 ? (
        <Link to="/incidentes?status=informes" className="text-[11.5px] text-ink-secondary hover:text-accentBlue">
          <Inbox className="mr-1 inline h-3.5 w-3.5 -mt-0.5" />{informesNovos} informe{informesNovos > 1 ? 's' : ''} novo{informesNovos > 1 ? 's' : ''} para ler
        </Link>
      ) : undefined}
    />
  )
}

// ── Reuniões de hoje ────────────────────────────────────────────────────────

function inicioDoDia(): Date { const d = new Date(); d.setHours(0, 0, 0, 0); return d }
function fimDoDia(): Date { const d = new Date(); d.setHours(23, 59, 59, 999); return d }
function fimDaJanelaDoPortal(): Date {
  const d = fimDoDia()
  d.setDate(d.getDate() + DIAS_JANELA_AGENDAMENTO)
  return d
}

/** AAAA-MM-DD no fuso do navegador — o formato do ?dia= da Agenda. */
function diaLocal(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** "hoje 16:00", "amanhã 16:00" ou "ter 01/12 16:00". */
function quandoCurto(iso: string, agora: number): string {
  const d = new Date(iso)
  const h = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
  if (diaLocal(d) === diaLocal(new Date(agora))) return `hoje ${h}`
  if (diaLocal(d) === diaLocal(new Date(agora + 86_400_000))) return `amanhã ${h}`
  const dia = d.toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit' }).replace('.', '').replace(',', '')
  return `${dia} ${h}`
}

/**
 * Hora da visita anterior a esta tela, por pessoa e por navegador. É lida no
 * começo da visita e regravada logo em seguida: o que foi reservado desde a
 * visita anterior aparece como novo durante esta. Na primeira visita (ou sem
 * storage no navegador) volta null e nada é marcado como novo — melhor do que
 * marcar a semana inteira.
 */
function useVisitaAnterior(chave: string): number | null {
  const [anterior] = useState<number | null>(() => {
    try {
      const v = Number(localStorage.getItem(chave))
      return v > 0 ? v : null
    } catch {
      return null
    }
  })
  useEffect(() => {
    try { localStorage.setItem(chave, String(Date.now())) } catch { /* sem storage: sem marcação de novas */ }
  }, [chave])
  return anterior
}

export function CardReunioes({ meuId }: { meuId: string }) {
  const agora = useAgora()
  const { data: hoje = [], isLoading } = useReunioesPeriodo(meuId, inicioDoDia(), fimDoDia())
  const { data: pendentes = [] } = useReunioesPendentes(meuId)
  // Reuniões em grupo do coordenador na janela em que o professor reserva —
  // inclusive as que ninguém reservou ainda (ver `prevista` no useAgendas).
  const { data: ocorrencias = [] } = useAgendaReunioesPeriodo(meuId, inicioDoDia(), fimDaJanelaDoPortal())
  const visitaAnterior = useVisitaAnterior(`ktm:hoje-grupo-visto:${meuId}`)

  const proximas = [...hoje]
    .sort((a, b) => a.data.localeCompare(b.data))
  const aindaVao = proximas.filter(r => new Date(r.data).getTime() >= agora).length
  const hora = (iso: string) => new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
  const ocorrenciaDaReuniao = new Map(ocorrencias.filter(o => o.reuniao_id).map(o => [o.reuniao_id!, o]))
  const nomeDa = (r: (typeof hoje)[number]) => {
    if (!isReuniaoGrupo(r)) return r.participantes[0]?.professor?.nome ?? r.titulo ?? 'Reunião'
    const o = ocorrenciaDaReuniao.get(r.id)
    return o ? `Grupo · ${r.participantes.length} de ${o.capacidade} vagas` : `Grupo · ${r.participantes.length} professores`
  }

  const semana = ocorrencias.filter(o => {
    const ms = new Date(o.data_hora).getTime()
    return ms + DURACAO_GRUPO_MIN * 60_000 > agora && ms <= agora + DIAS_JANELA_AGENDAMENTO * 86_400_000
  })
  const novasDe = (o: (typeof semana)[number]) => visitaAnterior == null
    ? []
    : o.participantes.filter(p => new Date(p.reservado_em).getTime() > visitaAnterior)
  const totalNovas = semana.reduce((s, o) => s + novasDe(o).length, 0)

  const blocoGrupo = semana.length > 0 ? (
    <div className="space-y-1 border-t border-line-soft pt-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2">
        <p className="label-micro">Em grupo · próximos {DIAS_JANELA_AGENDAMENTO} dias</p>
        {totalNovas > 0 && (
          <span className="text-[11px] font-medium text-aviso-okFg">
            {totalNovas} reserva{totalNovas === 1 ? '' : 's'} nova{totalNovas === 1 ? '' : 's'} desde a última visita
          </span>
        )}
      </div>
      <ul className="divide-y divide-line-soft">
        {semana.slice(0, MAX_ITENS).map(o => {
          const novas = novasDe(o)
          const n = o.participantes.length
          return (
            <li key={o.id}>
              <Link
                to={`/reunioes?aba=agenda&dia=${diaLocal(new Date(o.data_hora))}`}
                title={novas.length ? `Reservaram desde a última visita: ${novas.map(p => p.nome).join(', ')}` : undefined}
                className="flex items-center justify-between gap-3 py-1.5 hover:text-accentBlue"
              >
                <span className="min-w-0 truncate text-[12.5px] text-ink-secondary">{quandoCurto(o.data_hora, agora)}</span>
                <span className="flex flex-shrink-0 items-center gap-1.5 text-[11px] tabular-nums text-ink-muted">
                  {novas.length > 0 && (
                    <span className="rounded-full bg-aviso-okBg px-1.5 py-0.5 font-medium text-aviso-okFg">
                      +{novas.length} nova{novas.length === 1 ? '' : 's'}
                    </span>
                  )}
                  {n === 0 ? `ninguém ainda · 0 de ${o.capacidade}` : `${n} de ${o.capacidade} vagas`}
                </span>
              </Link>
            </li>
          )
        })}
      </ul>
      {semana.length > MAX_ITENS && <p className="text-[11px] text-ink-muted">e mais {semana.length - MAX_ITENS}</p>}
    </div>
  ) : undefined

  return (
    <Cartao
      titulo="Reuniões de hoje" icone={CalendarDays} carregando={isLoading}
      numero={proximas.length + pendentes.length}
      legenda={`${proximas.length} hoje (${aindaVao} ainda ${aindaVao === 1 ? 'vai' : 'vão'} acontecer)${pendentes.length ? ` · ${pendentes.length} para lançar` : ''}`}
      alerta={pendentes.length > 0}
      vazio="Nenhuma reunião hoje e nada para lançar."
      link="/reunioes" rotuloLink="Abrir a agenda"
      itens={[
        ...pendentes.slice(0, 2).map(r => ({
          chave: `p-${r.id}`, texto: `Lançar: ${nomeDa(r)}`,
          detalhe: new Date(r.data).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }), alerta: true,
        })),
        ...proximas.map(r => ({ chave: r.id, texto: nomeDa(r), detalhe: hora(r.data) })),
      ]}
      extra={blocoGrupo}
    />
  )
}

// ── Pendências do King ──────────────────────────────────────────────────────

export function CardPendencias() {
  const { data: fila = [], isLoading, isError } = usePendenciasFila()
  const abertas = fila.filter(p => !p.regularizado)
  const semMensagem = abertas.filter(p => !(p.ultimaMensagemEm != null && p.ultimaMensagemEstagio === p.estagio))
  const bloqueadas = abertas.filter(p => p.agendaBloqueada).length
  const ordenadas = [...semMensagem].sort((a, b) => b.estagio - a.estagio || b.dias - a.dias)

  if (isError) {
    return (
      <Cartao
        titulo="Pendências do King" icone={Hourglass} numero={0} legenda="" itens={[]}
        vazio="A régua do King não respondeu agora." link="/acompanhamento?aba=pendencias" rotuloLink="Abrir"
      />
    )
  }
  return (
    <Cartao
      titulo="Pendências do King" icone={Hourglass} carregando={isLoading}
      numero={semMensagem.length}
      legenda={`sem a mensagem do estágio${bloqueadas ? ` · ${bloqueadas} com agenda bloqueada` : ''}`}
      alerta={ordenadas.some(p => p.estagio === 3)}
      vazio="Todo mundo na régua já recebeu a mensagem do estágio."
      link="/acompanhamento?aba=pendencias" rotuloLink="Abrir pendências"
      itens={ordenadas.map(p => ({
        chave: String(p.id_Professor),
        texto: p.nome,
        detalhe: `${p.estagio}. ${ESTAGIO[p.estagio].titulo} · ${p.dias}d`,
        alerta: p.estagio === 3,
        to: p.professor_uuid ? `/professores/${p.professor_uuid}` : undefined,
      }))}
      extra={bloqueadas > 0 ? (
        <p className="text-[11.5px] text-ink-muted"><Lock className="mr-1 inline h-3 w-3 -mt-0.5" />Agendas bloqueadas são liberadas na aba Pendências.</p>
      ) : undefined}
    />
  )
}

// ── Minha Área ──────────────────────────────────────────────────────────────
// Um cartão só para o que é da pessoa (tarefas, fim de pausa, desafio
// assumido, perguntas de projeto, Mensagens do dia) — mesmo hook da lista
// Para fazer, então o número bate com o da Minha Área.

export function CardMinhaArea({ veTarefas, veProjetos, veMensagens }: { veTarefas: boolean; veProjetos: boolean; veMensagens: boolean }) {
  const d = useParaFazer({ tarefas: veTarefas, projetos: veProjetos, mensagens: veMensagens })
  const { pendentes, total } = d.mensagens
  return (
    <Cartao
      titulo="Minha Área" icone={ClipboardList} carregando={d.isLoading}
      numero={d.total}
      alerta={d.atrasados > 0}
      legenda={d.atrasados > 0 ? `para fazer · ${d.atrasados} atrasado${d.atrasados === 1 ? '' : 's'}` : 'para fazer'}
      vazio="Nada pendente com você."
      link="/minha-area" rotuloLink="Abrir"
      itens={[
        ...(pendentes > 0 ? [{
          chave: 'mensagens', texto: 'Mensagens do dia', detalhe: `${total - pendentes} de ${total} enviadas`, to: '/minha-area',
        }] : []),
        ...d.itens.map(i => ({
          chave: i.chave, texto: i.titulo, detalhe: i.prazoRotulo ?? undefined, alerta: i.grupo === 'atrasado', to: '/minha-area',
        })),
      ]}
    />
  )
}

// ── Página ──────────────────────────────────────────────────────────────────

function saudacao(): string {
  const h = new Date().getHours()
  return h < 12 ? 'Bom dia' : h < 18 ? 'Boa tarde' : 'Boa noite'
}

export function HojePage() {
  const { profile } = useAuth()
  const { canView } = useCanView()
  const meuId = profile?.id ?? null
  // Mensagens do dia e agenda são pessoais: só quem tem a própria lista/agenda.
  const temAgendaPropria = profile?.role === 'coordenacao' || profile?.role === 'admin'
  const primeiroNome = (profile?.nome ?? '').split(' ')[0]
  // Maiúscula só na primeira letra: o `capitalize` do CSS faria "21 De Setembro".
  const dataBruta = new Date().toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' })
  const dataHoje = dataBruta.charAt(0).toUpperCase() + dataBruta.slice(1)

  return (
    <div className="px-6 py-6 max-w-[1320px] mx-auto space-y-6">
      <header className="space-y-1">
        <p className="text-[12px] font-medium text-ink-muted">{dataHoje}</p>
        <h1 className="text-2xl font-semibold tracking-tight text-ink">{saudacao()}{primeiroNome ? `, ${primeiroNome}` : ''}</h1>
        <p className="text-[13px] text-ink-muted">O que pede ação hoje. Cada item leva direto ao lugar de resolver.</p>
      </header>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {canView('incidentes') && <CardIncidentes meuId={meuId} />}
        {temAgendaPropria && meuId && canView('reunioes-dia') && <CardReunioes meuId={meuId} />}
        {canView('pendencias') && <CardPendencias />}
        {(canView('convocacoes') || canView('projetos')) && (
          <CardMinhaArea
            veTarefas={canView('convocacoes')}
            veProjetos={canView('projetos')}
            veMensagens={temAgendaPropria && canView('convocacoes')}
          />
        )}
      </div>
    </div>
  )
}
