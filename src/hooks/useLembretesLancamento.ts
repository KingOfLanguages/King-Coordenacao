import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { buscarTudo } from '@/lib/buscarTudo'
import { invocarFuncao } from '@/lib/invocarFuncao'

// ─────────────────────────────────────────────────────────────────────────────
// Lembrete de lançamento por e-mail (segunda, quarta e sexta, 8h15). Quem monta a
// lista e envia é a Edge Function lembrete-lancamento; aqui é leitura do que ela
// gravou, o liga/desliga (admin) e o teste. Regra e tabelas: migration 20260820.
// ─────────────────────────────────────────────────────────────────────────────

export type ModoLembrete = 'desligado' | 'ensaio' | 'envio'
export type ResultadoLembrete =
  'ensaio' | 'enviando' | 'enviado' | 'falha' | 'sem_email' | 'repetido' | 'fora_do_limite'

export interface ConfigLembrete { modo: ModoLembrete; grupo_id: string | null; mais_de: number; limite: number }

export interface RodadaLembrete {
  id: string
  dia: string
  tipo: 'segunda' | 'quarta' | 'sexta'
  modo: 'ensaio' | 'envio'
  concluida_em: string | null
  erro: string | null
}

export interface ItemLembrete {
  professor_id: string
  email: string | null
  aulas: number
  dias: number | null
  trancada: boolean
  resultado: ResultadoLembrete
  erro: string | null
  professor: { nome: string; grupo: { id: string; nome: string } | null } | null
}

const CHAVE = 'lembretes-lancamento'

export function useConfigLembrete() {
  return useQuery({
    queryKey: [CHAVE, 'config'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('lembrete_lancamento_config').select('modo, grupo_id, mais_de, limite').single()
      if (error) throw error
      return data as ConfigLembrete
    },
  })
}

/** Última execução de cada dia (a segunda tentativa do dia substitui a primeira). */
export function useRodadasLembrete() {
  return useQuery({
    queryKey: [CHAVE, 'rodadas'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('lembrete_lancamento_rodadas')
        .select('id, dia, tipo, modo, concluida_em, erro')
        .order('dia', { ascending: false }).order('iniciada_em', { ascending: false })
        .limit(40)
      if (error) throw error
      const porDia = new Map<string, RodadaLembrete>()
      for (const r of (data ?? []) as RodadaLembrete[]) if (!porDia.has(r.dia)) porDia.set(r.dia, r)
      return [...porDia.values()]
    },
  })
}

export function useItensLembrete(dia: string | undefined) {
  return useQuery({
    queryKey: [CHAVE, 'itens', dia],
    enabled: !!dia,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('lembrete_lancamento_itens')
        .select('professor_id, email, aulas, dias, trancada, resultado, erro, professor:professores!professor_id (nome, grupo:grupos!grupo_id (id, nome))')
        .eq('dia', dia!)
        .order('aulas', { ascending: false })
      if (error) throw error
      return (data ?? []) as unknown as ItemLembrete[]
    },
  })
}

/** Quantos lembretes cada professor recebeu nas duas semanas que terminam em `dia`. */
export function useRecebidosEm2Semanas(dia: string | undefined) {
  return useQuery({
    queryKey: [CHAVE, 'recebidos', dia],
    enabled: !!dia,
    queryFn: async () => {
      const inicio = new Date(`${dia}T12:00:00Z`)
      inicio.setUTCDate(inicio.getUTCDate() - 13)
      const linhas = await buscarTudo<{ professor_id: string }>((de, ate) => supabase
        .from('lembrete_lancamento_itens')
        .select('professor_id')
        .eq('resultado', 'enviado')
        .gte('dia', inicio.toISOString().slice(0, 10)).lte('dia', dia!)
        .order('dia').order('professor_id')
        .range(de, ate))
      const total = new Map<string, number>()
      for (const l of linhas) total.set(l.professor_id, (total.get(l.professor_id) ?? 0) + 1)
      return total
    },
  })
}

export function useSalvarConfigLembrete() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (v: Partial<Pick<ConfigLembrete, 'modo' | 'grupo_id'>>) => {
      const { data, error } = await supabase
        .from('lembrete_lancamento_config')
        .update({ ...v, atualizado_em: new Date().toISOString() })
        .eq('id', true).select('modo')
      if (error) throw error
      // Sem permissão, a RLS não dá erro: só não muda nada.
      if (!data?.length) throw new Error('Só um administrador muda o envio.')
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: [CHAVE, 'config'] }),
  })
}

/** Manda as quatro versões do e-mail para quem clicou. */
export function useTestarLembrete() {
  return useMutation({
    mutationFn: () => invocarFuncao<{ enviados: number; para: string }>('lembrete-lancamento', { teste: true }),
  })
}
