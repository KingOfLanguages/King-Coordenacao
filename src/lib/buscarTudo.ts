// O PostgREST corta qualquer resposta em 1000 linhas, em silêncio: sem erro, só
// faltam as últimas. Em 12/2026 a King passou de 1000 professores ativos e o fim
// do alfabeto sumiu das telas.
//
// Toda lista que cresce com a King (professores, e-mails, incidentes, respostas)
// passa por aqui em vez de um `select` solto.

const PAGINA = 1000 // teto de linhas por resposta (max_rows do projeto)

interface Resposta<T> {
  data: T[] | null
  error: { message: string } | null
}

/**
 * Busca todas as páginas de uma consulta.
 *
 * A consulta precisa de uma ordem que não empate (termine em `.order('id')` ou
 * outra coluna única): com empate, uma linha pode se repetir numa página e
 * faltar na outra.
 *
 *   const profs = await buscarTudo((de, ate) =>
 *     supabase.from('professores').select('*').order('nome').order('id').range(de, ate))
 */
export async function buscarTudo<T>(
  pagina: (de: number, ate: number) => PromiseLike<Resposta<T>>,
): Promise<T[]> {
  const linhas: T[] = []
  for (let de = 0; ; de += PAGINA) {
    const { data, error } = await pagina(de, de + PAGINA - 1)
    if (error) throw error
    const lote = data ?? []
    linhas.push(...lote)
    if (lote.length < PAGINA) return linhas
  }
}
