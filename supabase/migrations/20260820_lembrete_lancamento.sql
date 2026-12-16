-- ─────────────────────────────────────────────────────────────────────────────
-- Lembrete de lançamento por e-mail: segunda, quarta e sexta (2026-12-16).
--
-- Regra do João: só recebe quem tem MAIS DE 10 aulas pendentes em aberto na hora
-- do envio. Segunda, lembrete; quarta, evite o trancamento da agenda; sexta,
-- lance antes do fim de semana. Em 16/12 eram 52 professores (1.275 das 2.069
-- aulas pendentes).
--
-- O lembrete NÃO segue a regra dos 15/30 dias do e-mail da coordenação (decisão
-- do João em 16/12: com ela, 99 dos 122 atrasados há 2+ dias ficariam sem
-- aviso). E também não pode contar como "último e-mail", senão travaria o
-- convite de reunião por 15 dias. Por isso tem registro próprio e não grava em
-- email_disparos — mesmo caminho do convite da trilha (20260806).
--
-- Nasce em modo 'ensaio': monta e grava a lista, não manda nada. Quem liga é um
-- admin, na aba "Lembretes por e-mail" das Pendências do King.
--
-- Ordem para subir: esta migration → função lembrete-lancamento → front →
-- 20260821 (o cron).
-- ─────────────────────────────────────────────────────────────────────────────


-- ── 1. Configuração (uma linha só) ──────────────────────────────────────────
CREATE TABLE IF NOT EXISTS lembrete_lancamento_config (
  id            boolean     PRIMARY KEY DEFAULT true CHECK (id),
  modo          text        NOT NULL DEFAULT 'ensaio'
                            CHECK (modo IN ('desligado', 'ensaio', 'envio')),
  grupo_id      uuid        REFERENCES grupos(id),                     -- NULL = todas as coordenações
  mais_de       integer     NOT NULL DEFAULT 10  CHECK (mais_de >= 0), -- 10 ⇒ recebe quem tem 11+
  limite        integer     NOT NULL DEFAULT 120 CHECK (limite BETWEEN 1 AND 250),
  atualizado_em timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE lembrete_lancamento_config IS
  'Liga/desliga do lembrete de lançamento. desligado = não roda; ensaio = monta a lista e não envia; envio = manda. limite protege a cota do Brevo (300/dia, dividida com convites e códigos).';

INSERT INTO lembrete_lancamento_config (id) VALUES (true) ON CONFLICT (id) DO NOTHING;


-- ── 2. O que aconteceu ──────────────────────────────────────────────────────
-- Uma linha por execução. erro preenchido = parou sem mandar (ex.: dado do King
-- desatualizado).
CREATE TABLE IF NOT EXISTS lembrete_lancamento_rodadas (
  id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  dia          date        NOT NULL,
  tipo         text        NOT NULL CHECK (tipo IN ('segunda', 'quarta', 'sexta')),
  modo         text        NOT NULL CHECK (modo IN ('ensaio', 'envio')),
  iniciada_em  timestamptz NOT NULL DEFAULT now(),
  concluida_em timestamptz,
  erro         text
);
CREATE INDEX IF NOT EXISTS idx_lembrete_lancamento_rodadas_dia
  ON lembrete_lancamento_rodadas (dia DESC, iniciada_em DESC);

-- Uma linha por professor por dia: é a chave que impede dois e-mails no mesmo
-- dia, mesmo se a rotina rodar duas vezes.
CREATE TABLE IF NOT EXISTS lembrete_lancamento_itens (
  dia          date        NOT NULL,
  professor_id uuid        NOT NULL REFERENCES professores(id) ON DELETE CASCADE,
  rodada_id    uuid        NOT NULL REFERENCES lembrete_lancamento_rodadas(id) ON DELETE CASCADE,
  email        text,
  aulas        integer     NOT NULL,
  dias         integer,
  trancada     boolean     NOT NULL DEFAULT false,
  resultado    text        NOT NULL
               CHECK (resultado IN ('ensaio', 'enviando', 'enviado', 'falha', 'sem_email', 'repetido', 'fora_do_limite')),
  erro         text,
  criado_em    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (dia, professor_id)
);
CREATE INDEX IF NOT EXISTS idx_lembrete_lancamento_itens_professor
  ON lembrete_lancamento_itens (professor_id, dia DESC);

COMMENT ON COLUMN lembrete_lancamento_itens.trancada IS
  'Agenda trancada pelo King por pendência de lançamento na hora do envio: na quarta muda o texto.';
COMMENT ON COLUMN lembrete_lancamento_itens.resultado IS
  'enviado = o Brevo aceitou (não prova leitura). enviando parado = a função caiu no meio: não reenvia, para não duplicar. repetido = mesmo endereço de outro cadastro do dia.';


-- ── 3. Quem recebe ──────────────────────────────────────────────────────────
-- Ativo, fora das contas de teste, com mais de N aulas pendentes. Fora também
-- quem está em pausa ou em recesso HOJE: o recesso chega do King como motivo de
-- bloqueio ("Professor de Recesso de fim de ano - 19/12/2026 até 01/01/2027") já
-- semanas antes de começar, então vale o período escrito ali. Recesso sem
-- período legível conta como em recesso.
CREATE OR REPLACE FUNCTION lembrete_lancamento_alvos()
RETURNS TABLE (
  professor_id uuid, nome text, email text, coordenador text,
  aulas integer, dias integer, trancada boolean
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH cfg AS (
    SELECT c.mais_de, c.grupo_id, (now() AT TIME ZONE 'America/Sao_Paulo')::date AS hoje
      FROM lembrete_lancamento_config c
  ),
  base AS (
    SELECT p.id, p.nome, p.email, co.nome AS coordenador,
           a.aulas_pendentes_qtd AS aulas,
           cfg.hoje - a.aulas_pendentes_data_mais_antiga AS dias,
           cfg.hoje,
           CASE WHEN jsonb_typeof(a.agendas_bloqueadas -> 'motivos') = 'array'
                THEN a.agendas_bloqueadas -> 'motivos' ELSE '[]'::jsonb END AS motivos
      FROM cfg
      JOIN professores p ON p.status = 'ativo'
                        AND NOT COALESCE(p.conta_teste, false)
                        AND (cfg.grupo_id IS NULL OR p.grupo_id = cfg.grupo_id)
      JOIN professor_acompanhamento a ON a.professor_id = p.id
                                     AND a.aulas_pendentes_qtd > cfg.mais_de
      LEFT JOIN grupos g    ON g.id = p.grupo_id
      LEFT JOIN profiles co ON co.id = g.coordenador_id
  ),
  motivo AS (
    SELECT b.id, b.hoje, m ->> 'motivo' AS texto,
           regexp_match(m ->> 'motivo', '(\d{2}/\d{2}/\d{4})\D+(\d{2}/\d{2}/\d{4})') AS periodo
      FROM base b CROSS JOIN LATERAL jsonb_array_elements(b.motivos) m
  ),
  fora AS (
    SELECT mo.id FROM motivo mo
     WHERE mo.texto = 'PROFESSOR_EM_PAUSA'
        OR (mo.texto ILIKE '%recesso%'
            AND (mo.periodo IS NULL
                 OR mo.hoje BETWEEN to_date(mo.periodo[1], 'DD/MM/YYYY')
                                AND to_date(mo.periodo[2], 'DD/MM/YYYY')))
  )
  SELECT b.id, b.nome, b.email, b.coordenador, b.aulas, b.dias,
         EXISTS (SELECT 1 FROM motivo mo
                  WHERE mo.id = b.id AND mo.texto ILIKE '%pendência%lançamento%')
    FROM base b
   WHERE NOT EXISTS (SELECT 1 FROM fora f WHERE f.id = b.id)
   ORDER BY b.aulas DESC, b.nome;
$$;

COMMENT ON FUNCTION lembrete_lancamento_alvos() IS
  'Quem recebe o lembrete de lançamento agora: ativo, com mais aulas pendentes que lembrete_lancamento_config.mais_de, fora de pausa e de recesso. Mais aulas primeiro.';


-- ── 4. Precisa rodar? ───────────────────────────────────────────────────────
-- O cron tenta às 8h15 e de novo às 8h45. A segunda só vale se a primeira não
-- terminou, parou com erro ou teve envio recusado.
CREATE OR REPLACE FUNCTION lembrete_lancamento_precisa_rodar()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH h AS (SELECT (now() AT TIME ZONE 'America/Sao_Paulo')::date AS hoje)
  SELECT c.modo <> 'desligado'
     AND (
       NOT EXISTS (SELECT 1 FROM lembrete_lancamento_rodadas r
                    WHERE r.dia = h.hoje AND r.modo = c.modo
                      AND r.concluida_em IS NOT NULL AND r.erro IS NULL)
       OR (c.modo = 'envio' AND EXISTS (SELECT 1 FROM lembrete_lancamento_itens i
                                         WHERE i.dia = h.hoje AND i.resultado = 'falha'))
     )
    FROM lembrete_lancamento_config c CROSS JOIN h;
$$;


-- ── 5. Acesso ───────────────────────────────────────────────────────────────
-- Leitura: quem trabalha a fila de pendências. Configuração: só admin. Rodadas e
-- itens só a função escreve (service_role ignora RLS).
ALTER TABLE lembrete_lancamento_config  ENABLE ROW LEVEL SECURITY;
ALTER TABLE lembrete_lancamento_rodadas ENABLE ROW LEVEL SECURITY;
ALTER TABLE lembrete_lancamento_itens   ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "lembrete_config_select" ON lembrete_lancamento_config;
CREATE POLICY "lembrete_config_select" ON lembrete_lancamento_config FOR SELECT TO authenticated
  USING (sou_admin() OR minha_role() IN ('coordenacao'::role_usuario, 'suporte'::role_usuario));
DROP POLICY IF EXISTS "lembrete_config_update" ON lembrete_lancamento_config;
CREATE POLICY "lembrete_config_update" ON lembrete_lancamento_config FOR UPDATE TO authenticated
  USING (sou_admin()) WITH CHECK (sou_admin());

DROP POLICY IF EXISTS "lembrete_rodadas_select" ON lembrete_lancamento_rodadas;
CREATE POLICY "lembrete_rodadas_select" ON lembrete_lancamento_rodadas FOR SELECT TO authenticated
  USING (sou_admin() OR minha_role() IN ('coordenacao'::role_usuario, 'suporte'::role_usuario));
DROP POLICY IF EXISTS "lembrete_itens_select" ON lembrete_lancamento_itens;
CREATE POLICY "lembrete_itens_select" ON lembrete_lancamento_itens FOR SELECT TO authenticated
  USING (sou_admin() OR minha_role() IN ('coordenacao'::role_usuario, 'suporte'::role_usuario));

REVOKE ALL ON lembrete_lancamento_config, lembrete_lancamento_rodadas, lembrete_lancamento_itens FROM anon, authenticated;
GRANT SELECT ON lembrete_lancamento_config, lembrete_lancamento_rodadas, lembrete_lancamento_itens TO authenticated;
GRANT UPDATE (modo, grupo_id, atualizado_em) ON lembrete_lancamento_config TO authenticated;
GRANT ALL ON lembrete_lancamento_config, lembrete_lancamento_rodadas, lembrete_lancamento_itens TO service_role;

-- REVOKE FROM public não tira o EXECUTE que o Supabase dá a anon/authenticated.
REVOKE ALL ON FUNCTION lembrete_lancamento_alvos()         FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION lembrete_lancamento_precisa_rodar() FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION lembrete_lancamento_alvos()         TO service_role;
GRANT EXECUTE ON FUNCTION lembrete_lancamento_precisa_rodar() TO service_role;
