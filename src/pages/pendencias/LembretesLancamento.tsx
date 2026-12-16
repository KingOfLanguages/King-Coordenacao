import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'
import { AlertTriangle, Lock, Mail } from 'lucide-react'
import {
  useConfigLembrete, useRodadasLembrete, useItensLembrete, useRecebidosEm2Semanas,
  useSalvarConfigLembrete, useTestarLembrete,
  type ItemLembrete, type ModoLembrete, type ResultadoLembrete, type RodadaLembrete,
} from '@/hooks/useLembretesLancamento'
import { useGrupos } from '@/hooks/useGrupos'
import { useAuth } from '@/contexts/AuthContext'
import { canConfig } from '@/lib/permissions'
import { Abas } from '@/components/ui/abas'
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select'
import { cn } from '@/lib/utils'

// ─────────────────────────────────────────────────────────────────────────────
// Lembretes por e-mail — o que a rotina de segunda, quarta e sexta fez: quem
// recebeu, quem não recebeu e quem segue sem lançar mesmo recebendo. O envio
// nasce em ensaio; ligar é decisão de admin, aqui.
// ─────────────────────────────────────────────────────────────────────────────

const TODAS = 'todas'
/** Em 2 semanas cabem 6 lembretes; 5 já conta, porque feriado derruba um. */
const INSISTENTE = 5

const MODO: Record<ModoLembrete, { rotulo: string; explica: string; chip: string }> = {
  desligado: { rotulo: 'Desligado', explica: 'Não monta lista nem envia.',             chip: 'bg-surface-muted text-ink-secondary' },
  ensaio:    { rotulo: 'Ensaio',    explica: 'Monta a lista, mas não envia nada.',     chip: 'bg-aviso-infoBg text-aviso-infoFg' },
  envio:     { rotulo: 'Ligado',    explica: 'Envia os e-mails nos dias de lembrete.', chip: 'bg-aviso-okBg text-aviso-okFg' },
}

const RESULTADO: Record<ResultadoLembrete, { rotulo: string; cor: string }> = {
  ensaio:         { rotulo: 'Receberia',            cor: 'text-aviso-infoFg' },
  enviado:        { rotulo: 'Enviado',              cor: 'text-aviso-okFg' },
  enviando:       { rotulo: 'Não confirmado',       cor: 'text-aviso-warnFg' },
  falha:          { rotulo: 'Recusado',             cor: 'text-aviso-warnFg' },
  sem_email:      { rotulo: 'Sem e-mail válido',    cor: 'text-aviso-warnFg' },
  repetido:       { rotulo: 'E-mail já usado hoje', cor: 'text-ink-muted' },
  fora_do_limite: { rotulo: 'Fora do limite do dia', cor: 'text-aviso-warnFg' },
}

const DIA: Record<RodadaLembrete['tipo'], string> = { segunda: 'Seg', quarta: 'Qua', sexta: 'Sex' }
const ddmm = (dia: string) => `${dia.slice(8, 10)}/${dia.slice(5, 7)}`
const recebeu = (i: ItemLembrete) => i.resultado === 'enviado' || i.resultado === 'ensaio'

type Filtro = 'todos' | 'nao' | 'insistentes'

export function LembretesLancamento() {
  const { profile } = useAuth()
  const { data: rodadas = [], isLoading, error } = useRodadasLembrete()
  const { data: grupos = [] } = useGrupos()
  const [diaEscolhido, setDiaEscolhido] = useState<string | null>(null)
  const [filtro, setFiltro] = useState<Filtro>('todos')
  const [grupo, setGrupo]   = useState(TODAS)

  const rodada = rodadas.find(r => r.dia === diaEscolhido) ?? rodadas[0]
  const { data: itens = [], isLoading: carregandoItens } = useItensLembrete(rodada?.dia)
  const { data: recebidos } = useRecebidosEm2Semanas(rodada?.dia)

  const doGrupo = useMemo(
    () => grupo === TODAS ? itens : itens.filter(i => i.professor?.grupo?.id === grupo),
    [itens, grupo],
  )
  const ehInsistente = (i: ItemLembrete) => (recebidos?.get(i.professor_id) ?? 0) >= INSISTENTE
  const nao         = doGrupo.filter(i => !recebeu(i))
  const insistentes = doGrupo.filter(ehInsistente)
  const lista = filtro === 'nao' ? nao : filtro === 'insistentes' ? insistentes : doGrupo

  if (error) {
    return (
      <div className="card-surface p-8 text-center text-[13px] text-ink-secondary">
        Não consegui carregar os lembretes: {(error as Error).message}
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <Controle admin={canConfig(profile)} podeTestar={canConfig(profile) || profile?.role === 'coordenacao'} />

      {isLoading ? (
        <div className="card-surface h-40 animate-pulse" />
      ) : !rodada ? (
        <div className="card-surface flex flex-col items-center gap-2 p-12 text-center">
          <Mail className="h-7 w-7 text-ink-muted" />
          <p className="text-[13px] font-medium text-ink-secondary">Nenhum lembrete ainda.</p>
          <p className="text-[12px] text-ink-muted">A primeira lista aparece aqui na próxima segunda, quarta ou sexta, depois das 8h15.</p>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Abas<string>
              ariaLabel="Dia do lembrete"
              tamanho="sm"
              valor={rodada.dia}
              onChange={setDiaEscolhido}
              abas={rodadas.slice(0, 6).map(r => ({ id: r.dia, label: `${DIA[r.tipo]} ${ddmm(r.dia)}` }))}
            />
            <Select value={grupo} onValueChange={setGrupo}>
              <SelectTrigger className="h-9 w-[190px] bg-surface-canvas border-line text-[13px]"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={TODAS}>Todas as coordenações</SelectItem>
                {grupos.map(g => <SelectItem key={g.id} value={g.id}>{g.nome}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>

          {rodada.erro && (
            <p className="flex items-start gap-2 rounded-xl border border-aviso-warnBd bg-aviso-warnBg px-4 py-3 text-[13px] text-aviso-warnFg">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              O lembrete desse dia parou antes do fim: {rodada.erro}
            </p>
          )}

          <Abas<Filtro>
            ariaLabel="Filtro"
            tamanho="sm"
            valor={filtro}
            onChange={setFiltro}
            abas={[
              { id: 'todos',       label: 'Na lista', n: doGrupo.length },
              { id: 'nao',         label: rodada.modo === 'ensaio' ? 'Não receberiam' : 'Não receberam', n: nao.length, alerta: true },
              { id: 'insistentes', label: 'Recebem e não lançam', n: insistentes.length, alerta: true },
            ]}
          />

          <div className="card-surface overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-[13px]">
                <thead>
                  <tr className="border-b border-line text-left text-[11px] uppercase tracking-wide text-ink-muted">
                    <th className="px-4 py-2.5 font-medium">Professor</th>
                    <th className="px-4 py-2.5 text-center font-medium">Aulas pendentes</th>
                    <th className="px-4 py-2.5 text-center font-medium">Dias sem lançar</th>
                    <th className="px-4 py-2.5 text-center font-medium">Lembretes em 2 semanas</th>
                    <th className="px-4 py-2.5 font-medium">Resultado</th>
                  </tr>
                </thead>
                <tbody>
                  {carregandoItens ? (
                    <tr><td colSpan={5} className="px-4 py-10 text-center text-ink-muted">Carregando…</td></tr>
                  ) : lista.length === 0 ? (
                    <tr><td colSpan={5} className="px-4 py-10 text-center text-ink-muted">Ninguém aqui.</td></tr>
                  ) : lista.map(i => (
                    <tr key={i.professor_id} className="border-b border-line-soft last:border-0">
                      <td className="px-4 py-2.5">
                        <Link to={`/professores/${i.professor_id}`} className="font-medium text-ink hover:text-accentBlue hover:underline">
                          {i.professor?.nome ?? 'Professor'}
                        </Link>
                        <span className="flex flex-wrap items-center gap-x-1.5 text-[11.5px] text-ink-muted">
                          {i.professor?.grupo?.nome ?? 'Sem coordenação'}
                          {i.trancada && <span className="inline-flex items-center gap-1 whitespace-nowrap"><Lock className="h-3 w-3 shrink-0" /> agenda trancada</span>}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-center font-semibold tabular-nums text-ink">{i.aulas}</td>
                      <td className="px-4 py-2.5 text-center tabular-nums text-ink-secondary">{i.dias ?? '—'}</td>
                      <td className={cn('px-4 py-2.5 text-center tabular-nums', ehInsistente(i) ? 'font-semibold text-aviso-warnFg' : 'text-ink-secondary')}>
                        {recebidos?.get(i.professor_id) ?? 0}
                      </td>
                      <td className={cn('px-4 py-2.5 font-medium', RESULTADO[i.resultado].cor)} title={i.erro ?? undefined}>
                        {RESULTADO[i.resultado].rotulo}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <p className="text-[11px] leading-relaxed text-ink-subtle">
            <strong>Enviado</strong> = o serviço de e-mail aceitou; não quer dizer que o professor leu.
            {' '}<strong>Recebem e não lançam</strong> = {INSISTENTE} lembretes ou mais em 2 semanas e ainda na lista: hora de chamar pessoalmente.
            {' '}<strong>Agenda trancada</strong> = bloqueada pelo King por falta de lançamento.
            {' '}Professor em recesso, em pausa ou desligado não entra na lista. Feriado nacional não tem lembrete.
          </p>
        </>
      )}
    </div>
  )
}

// ─── Liga, desliga e testa ────────────────────────────────────────────────────

function Controle({ admin, podeTestar }: { admin: boolean; podeTestar: boolean }) {
  const { data: cfg } = useConfigLembrete()
  const { data: grupos = [] } = useGrupos()
  const salvar = useSalvarConfigLembrete()
  const testar = useTestarLembrete()
  const [confirmando, setConfirmando] = useState(false)
  if (!cfg) return null

  const alcance = grupos.find(g => g.id === cfg.grupo_id)?.nome ?? 'todas as coordenações'

  async function mudar(v: { modo?: ModoLembrete; grupo_id?: string | null }) {
    try {
      await salvar.mutateAsync(v)
      setConfirmando(false)
      toast.success('Lembretes atualizados.')
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Não consegui salvar.')
    }
  }
  async function mandarTeste() {
    try {
      const r = await testar.mutateAsync()
      toast.success(`${r.enviados} e-mails de teste enviados pra ${r.para}.`)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Não consegui mandar o teste.')
    }
  }

  return (
    <section className="card-surface space-y-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <p className="flex flex-wrap items-center gap-2 text-[13.5px] font-medium text-ink">
            <span className={cn('rounded-full px-2.5 py-0.5 text-[12px] font-semibold', MODO[cfg.modo].chip)}>{MODO[cfg.modo].rotulo}</span>
            {MODO[cfg.modo].explica}
          </p>
          <p className="text-[12.5px] text-ink-muted">
            Segunda, quarta e sexta às 8h15, pra quem tem mais de {cfg.mais_de} aulas pendentes, em {alcance}.
          </p>
        </div>
        {podeTestar && (
          <button
            onClick={mandarTeste}
            disabled={testar.isPending}
            className="btn-press inline-flex items-center gap-1.5 rounded-full border border-line bg-surface-canvas px-3 py-1.5 text-[12.5px] font-medium text-ink-secondary transition-colors hover:text-ink disabled:opacity-50"
          >
            <Mail className="h-3.5 w-3.5" />
            {testar.isPending ? 'Mandando…' : 'Mandar um teste pra mim'}
          </button>
        )}
      </div>

      {admin && (
        <div className="flex flex-wrap items-center gap-2 border-t border-line-soft pt-3">
          <Abas<ModoLembrete>
            ariaLabel="Envio"
            tamanho="sm"
            valor={cfg.modo}
            onChange={modo => modo === cfg.modo ? undefined : modo === 'envio' ? setConfirmando(true) : mudar({ modo })}
            abas={(['desligado', 'ensaio', 'envio'] as const).map(m => ({ id: m, label: MODO[m].rotulo }))}
          />
          <Select value={cfg.grupo_id ?? TODAS} onValueChange={v => mudar({ grupo_id: v === TODAS ? null : v })}>
            <SelectTrigger aria-label="Quem recebe" className="h-9 w-[190px] bg-surface-canvas border-line text-[13px]"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={TODAS}>Todas as coordenações</SelectItem>
              {grupos.map(g => <SelectItem key={g.id} value={g.id}>{g.nome}</SelectItem>)}
            </SelectContent>
          </Select>
          {confirmando && (
            <span className="flex flex-wrap items-center gap-2 text-[12.5px] text-ink-secondary">
              Os e-mails passam a sair de verdade, em {alcance}.
              <button onClick={() => mudar({ modo: 'envio' })} disabled={salvar.isPending} className="btn-press rounded-full bg-accentBlue px-3 py-1 font-medium text-white disabled:opacity-50">Ligar envio</button>
              <button onClick={() => setConfirmando(false)} className="btn-press rounded-full px-3 py-1 font-medium text-ink-secondary hover:text-ink">Cancelar</button>
            </span>
          )}
        </div>
      )}
    </section>
  )
}
