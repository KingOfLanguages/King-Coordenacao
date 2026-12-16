// ─────────────────────────────────────────────────────────────────────────────
// O e-mail do lembrete de lançamento — proposta A, "O número" (João, 16/12/2026).
//
// Só o logo é imagem: com imagens bloqueadas a mensagem continua inteira. Tudo em
// tabela e estilo inline, fonte Arial, porque é o que o Gmail respeita. Este
// arquivo não envia nada e não depende do Deno, para dar para conferir fora dele.
// ─────────────────────────────────────────────────────────────────────────────

export type Tipo = 'segunda' | 'quarta' | 'sexta'

export interface DadosEmail {
  tipo: Tipo
  /** Agenda trancada pelo King por falta de lançamento: muda o texto da quarta. */
  trancada: boolean
  primeiroNome: string
  aulas: number
  coordenador: string | null
  /** Endereço público do site, de onde sai o logo. */
  siteUrl: string
}

const LINK_PLATAFORMA = 'https://app.kingmanagementsystem.com.br/'
const VERMELHO = '#cc213a'
const MARINHO  = '#13294b'
const AMARELO  = '#ffcf4d'
const BRANCO   = '#ffffff'
const FONTE    = 'font-family:Arial,Helvetica,sans-serif;'

/** Acima disto os quadradinhos viram parede: mostra 35 e escreve "e mais N". */
const MAX_QUADRADOS = 35
const POR_LINHA = 7

const CORES: Record<Tipo, { fundo: string; numero: string; texto: string; botao: string; botaoTexto: string; logo: string }> = {
  segunda: { fundo: MARINHO,  numero: AMARELO, texto: BRANCO,  botao: AMARELO, botaoTexto: MARINHO,  logo: 'king-logo-dark.png' },
  quarta:  { fundo: VERMELHO, numero: BRANCO,  texto: BRANCO,  botao: BRANCO,  botaoTexto: VERMELHO, logo: 'king-logo-dark.png' },
  sexta:   { fundo: AMARELO,  numero: MARINHO, texto: MARINHO, botao: MARINHO, botaoTexto: BRANCO,   logo: 'king-logo.png' },
}

/** A frase de quarta e a de sexta são do João, palavra por palavra. */
export function frase(tipo: Tipo, trancada: boolean): string {
  if (tipo === 'segunda') return 'COMECE A SEMANA COM AS AULAS LANÇADAS'
  if (tipo === 'sexta')   return 'NÃO ESQUEÇA DE FAZER OS LANÇAMENTOS DAS AULAS ANTES DO FIM DE SEMANA'
  return trancada
    ? 'SUA AGENDA ESTÁ TRANCADA, REALIZE O LANÇAMENTO DAS AULAS'
    : 'EVITE O TRANCAMENTO DA SUA AGENDA, REALIZE O LANÇAMENTO DAS AULAS'
}

export function assunto(tipo: Tipo, trancada: boolean, aulas: number): string {
  return tipo === 'segunda' ? `Lembrete: você tem ${aulas} aulas pra lançar` : frase(tipo, trancada)
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function quadrados(aulas: number, cor: string): string {
  const mostra = Math.min(aulas, MAX_QUADRADOS)
  let linhas = ''
  for (let i = 0; i < mostra; i += POR_LINHA) {
    const n = Math.min(POR_LINHA, mostra - i)
    linhas += '<tr>' + (
      '<td style="padding:0 7px 7px 0;"><div style="width:30px;height:30px;border:3px solid ' + cor
      + ';border-radius:7px;font-size:0;line-height:0;">&nbsp;</div></td>'
    ).repeat(n) + '</tr>'
  }
  const resto = aulas - mostra
  return `<table role="presentation" cellpadding="0" cellspacing="0">${linhas}</table>`
    + (resto > 0 ? `<p style="margin:4px 0 0;${FONTE}font-size:19px;font-weight:bold;color:${cor};">e mais ${resto}</p>` : '')
}

export function montarHtml(d: DadosEmail): string {
  const c = CORES[d.tipo]
  const nome = esc(d.primeiroNome)
  // Lançar não destranca sozinho depois de 5 dias: quem já está trancado precisa
  // falar com a coordenação.
  const depois = d.tipo === 'quarta' && d.trancada
    ? `<p style="margin:-12px 0 26px;${FONTE}font-size:17px;line-height:1.4;color:${c.texto};">Depois de lançar, fale com a coordenação pra gente ver a liberação.</p>`
    : ''
  const assina = d.coordenador ? `${esc(d.coordenador)} · Coordenação King` : 'Coordenação King'

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>@media (min-width:560px){.num{font-size:190px!important}.frase{font-size:30px!important}}</style></head>
<body style="margin:0;padding:0;background:#eceef2;">
<div style="display:none;max-height:0;overflow:hidden;">${nome}, você tem ${d.aulas} aulas sem lançamento.</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;">
<tr><td bgcolor="${c.fundo}" style="background:${c.fundo};padding:28px 28px 32px;">
<img src="${d.siteUrl}/${c.logo}" width="124" alt="King of Languages" style="display:block;border:0;${FONTE}font-size:16px;font-weight:bold;color:${c.texto};">
<p style="margin:30px 0 0;${FONTE}font-size:19px;color:${c.texto};">${nome}, você tem</p>
<p class="num" style="margin:0 0 0 -6px;${FONTE}font-size:164px;line-height:.95;font-weight:bold;letter-spacing:-8px;color:${c.numero};">${d.aulas}</p>
<p style="margin:6px 0 22px;${FONTE}font-size:24px;line-height:1.2;font-weight:bold;color:${c.texto};">aulas sem lançamento</p>
${quadrados(d.aulas, c.numero)}
<p class="frase" style="margin:24px 0 26px;${FONTE}font-size:24px;line-height:1.22;font-weight:bold;color:${c.texto};">${frase(d.tipo, d.trancada)}</p>
${depois}<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
<td align="center" bgcolor="${c.botao}" style="border-radius:12px;"><a href="${LINK_PLATAFORMA}" style="display:block;padding:19px 12px;${FONTE}font-size:18px;font-weight:bold;color:${c.botaoTexto};text-decoration:none;">Lançar minhas aulas</a></td></tr></table>
</td></tr>
<tr><td style="padding:22px 28px 28px;${FONTE}font-size:14px;line-height:1.5;color:#4a5568;">Teve problema pra lançar? Chama a gente no <strong style="color:${MARINHO};">WhatsApp da coordenação</strong>.<br>${assina}</td></tr>
</table></td></tr></table>
</body>
</html>`
}

// ─── Que dia é hoje ──────────────────────────────────────────────────────────

/** Sexta-feira Santa do ano (Páscoa − 2 dias), em MM-DD. */
function sextaSanta(ano: number): string {
  const a = ano % 19, b = Math.floor(ano / 100), c = ano % 100
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25)
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7
  const m = Math.floor((a + 11 * h + 22 * l) / 451)
  const mes = Math.floor((h + l - 7 * m + 114) / 31), dia = ((h + l - 7 * m + 114) % 31) + 1
  return new Date(Date.UTC(ano, mes - 1, dia - 2)).toISOString().slice(5, 10)
}

const FERIADOS_FIXOS = new Set(['01-01', '04-21', '05-01', '09-07', '10-12', '11-02', '11-15', '11-20', '12-25'])

/** A King só para em feriado nacional (MAPA). `dia` = YYYY-MM-DD. */
export function ehFeriadoNacional(dia: string): boolean {
  const mmdd = dia.slice(5)
  return FERIADOS_FIXOS.has(mmdd) || mmdd === sextaSanta(Number(dia.slice(0, 4)))
}

/** O lembrete do dia, ou null se não é dia de mandar. */
export function tipoDoDia(dia: string): Tipo | null {
  if (ehFeriadoNacional(dia)) return null
  const semana = new Date(`${dia}T12:00:00Z`).getUTCDay()
  return semana === 1 ? 'segunda' : semana === 3 ? 'quarta' : semana === 5 ? 'sexta' : null
}
