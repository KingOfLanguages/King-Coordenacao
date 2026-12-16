import { ArrowRight } from 'lucide-react'
import { COORD_WHATSAPP_NUM } from '@/components/portal/contato'
import type { TrilhaPendente as Trilha } from '@/hooks/usePortalAgendamento'

// ─────────────────────────────────────────────────────────────────────────────
// /agendar de quem ainda está no Welcome Path: a reunião com a coordenação só
// abre depois da última etapa (pedido do RH, 16/12/2026). Os links nem chegam
// aqui — o servidor não manda. A tela diz quanto falta e leva de volta à trilha.
// ─────────────────────────────────────────────────────────────────────────────

const AJUDA = `https://wa.me/${COORD_WHATSAPP_NUM}?text=${encodeURIComponent('Olá! Estou na trilha de boas-vindas e preciso de ajuda.')}`

export function TrilhaPendente({ professorNome, trilha }: { professorNome: string; trilha: Trilha }) {
  const { feitas, total } = trilha
  const comecou = feitas > 0
  const faltam = total - feitas

  return (
    <div className="w-full max-w-md space-y-6 animate-fade-up">
      <div className="space-y-2">
        <span className="label-micro flex items-center gap-1.5 text-accentBlue">
          <span className="h-1.5 w-1.5 rounded-full bg-accentBlue" />
          Portal de agendamento
        </span>
        <h1 className="text-[1.7rem] font-bold tracking-[-0.03em] text-ink leading-none">
          Olá, {professorNome}!
        </h1>
        <p className="text-[14px] text-ink-muted leading-relaxed">
          Sua primeira reunião com a coordenação abre assim que você concluir a trilha de boas-vindas.
        </p>
      </div>

      <div className="rounded-2xl border border-line-soft bg-surface-canvas p-5">
        <p className="text-[14.5px] font-semibold text-ink">
          {comecou
            ? <>Você concluiu <span className="tabular-nums">{feitas} de {total}</span> etapas</>
            : 'Você ainda não concluiu nenhuma etapa'}
        </p>
        <p className="mt-1 text-[12.5px] leading-relaxed text-ink-muted">
          {comecou
            ? `${faltam === 1 ? 'Falta 1 etapa' : `Faltam ${faltam} etapas`}. Dá pra continuar de onde você parou.`
            : `São ${total} etapas, e o prazo começa a contar quando você abre a trilha.`}
        </p>

        <div
          role="progressbar"
          aria-label="Etapas concluídas da trilha"
          aria-valuemin={0}
          aria-valuemax={total}
          aria-valuenow={feitas}
          className="mt-4 h-2 overflow-hidden rounded-full bg-surface-subtle"
        >
          <div className="h-full rounded-full bg-accentBlue" style={{ width: `${(feitas / total) * 100}%` }} />
        </div>

        {/* <a> e não <Link>: voltar daqui recarrega as opções, sem a resposta antiga em cache. */}
        <a
          href="/welcome-path"
          className="btn-press group mt-5 flex h-11 w-full items-center justify-center gap-2 rounded-full bg-ink text-[13.5px] font-medium text-ink-inverse hover:bg-ink/90"
        >
          {comecou ? 'Continuar a trilha' : 'Começar a trilha'}
          <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
        </a>
      </div>

      <p className="text-center text-[12.5px] leading-relaxed text-ink-muted">
        Travou em alguma etapa?{' '}
        <a
          href={AJUDA}
          target="_blank"
          rel="noopener noreferrer"
          className="font-medium text-accentBlue underline-offset-2 hover:underline"
        >
          Fale com a gente no WhatsApp
        </a>
      </p>
    </div>
  )
}
