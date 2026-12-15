// O PostgREST corta qualquer resposta em 1000 linhas, em silêncio. Mesma peça de
// src/lib/buscarTudo.ts, para as Edge Functions: a consulta precisa de uma ordem
// que não empate (termine em `.order('id')`).

const PAGINA = 1000

export async function buscarTudo<T>(
  pagina: (de: number, ate: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>,
): Promise<T[]> {
  const linhas: T[] = []
  for (let de = 0; ; de += PAGINA) {
    const { data, error } = await pagina(de, de + PAGINA - 1)
    if (error) throw new Error(error.message)
    const lote = (data ?? []) as T[]
    linhas.push(...lote)
    if (lote.length < PAGINA) return linhas
  }
}
