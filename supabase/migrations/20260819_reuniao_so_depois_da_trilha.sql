-- ─────────────────────────────────────────────────────────────────────────────
-- Reunião com a coordenação só depois da trilha (2026-12-16).
--
-- Pedido do RH: professores novos marcavam a reunião logo no início do Welcome
-- Path. A trilha estava certa (o botão só aparece no fim); o que furava era o
-- e-mail de convocação com o link do /agendar, que não conferia a trilha. De
-- 16/11 a 16/12, 62 dos 90 receberam o link antes de concluir e 20 marcaram;
-- dos 28 que não receberam, nenhum marcou.
--
-- wp_trilha_aberta() é a regra única, lida por:
--   • portal-agendamento-lookup  → não devolve nenhum link de agenda;
--   • enviar-email-massa e enviar-convite-email → não mandam o e-mail;
--   • gerar_contatos_dia e gerar_contatos_dia_batch → fora da lista normal;
--   • Índice de atenção e Mensagens do dia → mostram "na trilha".
--
-- Trilha aberta = liberado (welcome_path_liberacoes), não dispensado e sem
-- concluir. NÃO usar wp_trilha_liberada() aqui: no modo "aberta a todos" ela é
-- true para qualquer professor e trancaria os veteranos fora da agenda.
--
-- Ordem para subir: esta migration → as três functions → o front.
-- ─────────────────────────────────────────────────────────────────────────────


-- ── 1. A regra ──────────────────────────────────────────────────────────────
-- Uma linha por professor com a trilha aberta, com o andamento para a tela
-- ("8 de 15"). p_professor_ids = NULL devolve todos.
--
-- Quem já tem todas as etapas obrigatórias fica de fora mesmo sem concluida_em
-- (ex.: uma etapa desativada depois que ele fez as outras: o fechamento da
-- jornada só roda quando ele volta à trilha). Sem etapa obrigatória ativa,
-- ninguém é travado.
CREATE OR REPLACE FUNCTION wp_trilha_aberta(p_professor_ids uuid[] DEFAULT NULL)
RETURNS TABLE (professor_id uuid, etapas_feitas integer, etapas_total integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH etapas AS (
    SELECT e.id FROM welcome_path_etapas e WHERE e.ativa AND e.obrigatoria
  ),
  total AS (
    SELECT count(*)::int AS n FROM etapas
  ),
  abertas AS (
    SELECT l.professor_id,
           (SELECT count(*)::int
              FROM welcome_path_progresso w
              JOIN etapas e ON e.id = w.etapa_id
             WHERE w.professor_id = l.professor_id
               AND w.concluida_em IS NOT NULL) AS feitas
      FROM welcome_path_liberacoes l
      LEFT JOIN welcome_path_jornada j ON j.professor_id = l.professor_id
     WHERE j.concluida_em IS NULL
       AND NOT EXISTS (SELECT 1 FROM welcome_path_dispensas d WHERE d.professor_id = l.professor_id)
       AND (p_professor_ids IS NULL OR l.professor_id = ANY (p_professor_ids))
  )
  SELECT a.professor_id, a.feitas, t.n
    FROM abertas a CROSS JOIN total t
   WHERE a.feitas < t.n;
$$;

COMMENT ON FUNCTION wp_trilha_aberta(uuid[]) IS
  'Professores liberados na trilha, não dispensados e que ainda não concluíram: não marcam reunião com a coordenação nem recebem convocação até terminar.';

-- Só ids e contagem — o mesmo que as telas logadas já leem de
-- welcome_path_liberacoes e welcome_path_progresso. Professor (anon) não lê.
REVOKE ALL ON FUNCTION wp_trilha_aberta(uuid[]) FROM public, anon;
GRANT EXECUTE ON FUNCTION wp_trilha_aberta(uuid[]) TO authenticated, service_role;


-- ── 2. Mensagens do dia: fora da lista normal ───────────────────────────────
-- Corpo igual ao que está no banco em 2026-12-16 (20260787) + o filtro da
-- trilha. As linhas de pendência (estágios 2 e 3) continuam entrando: ali o
-- assunto é aula sem lançar. O e-mail delas é barrado pela enviar-convite-email.

CREATE OR REPLACE FUNCTION public.gerar_contatos_dia(p_coordenador_id uuid)
 RETURNS SETOF contatos_diarios
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_existe   INT;
  v_carencia uuid[];
  v_trilha   uuid[];
BEGIN
  IF auth.uid() <> p_coordenador_id AND NOT sou_admin() THEN
    RAISE EXCEPTION 'Sem permissão para gerar contatos deste coordenador.';
  END IF;

  SELECT count(*) INTO v_existe
    FROM contatos_diarios
   WHERE coordenador_id = p_coordenador_id AND data = CURRENT_DATE;

  IF v_existe = 0 THEN
    v_carencia := ARRAY(SELECT ec.professor_id FROM email_carencia() ec);
    v_trilha   := ARRAY(SELECT t.professor_id FROM wp_trilha_aberta() t);

    INSERT INTO contatos_diarios (coordenador_id, professor_id, data)
    SELECT p_coordenador_id, p.id, CURRENT_DATE
    FROM professores p
    WHERE p.status = 'ativo' AND p.coordenador_id = p_coordenador_id
      -- (0) recebeu e-mail nos últimos 15 dias (email_carencia)
      AND NOT (p.id = ANY (v_carencia))
      -- (0b) ainda está fazendo a trilha: a reunião só abre quando ela acaba
      AND NOT (p.id = ANY (v_trilha))
      -- (a) reunião de monitoramento 1:1 realizada nos últimos 30 dias
      AND NOT EXISTS (
        SELECT 1 FROM reuniao_professores rp
        JOIN reunioes r ON r.id = rp.reuniao_id
        WHERE rp.professor_id = p.id
          AND rp.status = 'realizada'
          AND r.data >= (CURRENT_DATE - INTERVAL '30 days')
      )
      -- (b) última reunião reportada pelo KMS nos últimos 30 dias
      AND NOT EXISTS (
        SELECT 1 FROM professor_acompanhamento pa
        WHERE pa.professor_id = p.id
          AND pa.reuniao_ultima IS NOT NULL
          AND pa.reuniao_ultima >= (CURRENT_DATE - INTERVAL '30 days')
      )
      -- (c) inscrição confirmada em agenda coletiva (horário recente ou futuro)
      AND NOT EXISTS (
        SELECT 1 FROM agenda_inscricoes ai
        JOIN agenda_horarios ah ON ah.id = ai.horario_id
        WHERE ai.professor_id = p.id
          AND ai.status = 'confirmada'
          AND ah.data_hora >= (CURRENT_DATE - INTERVAL '30 days')
      )
    ORDER BY (
      SELECT max(cd.data) FROM contatos_diarios cd
       WHERE cd.professor_id = p.id AND cd.enviado
    ) ASC NULLS FIRST, p.nome ASC
    LIMIT 20
    ON CONFLICT (coordenador_id, professor_id, data) DO NOTHING;
  END IF;

  RETURN QUERY
    SELECT * FROM contatos_diarios
     WHERE coordenador_id = p_coordenador_id AND data = CURRENT_DATE;
END;
$function$;

CREATE OR REPLACE FUNCTION public.gerar_contatos_dia_batch(p_coordenador_id uuid, p_extras jsonb, p_prioridade jsonb, p_excluir_normal uuid[], p_limite integer)
 RETURNS SETOF contatos_diarios
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_existe     int;
  v_prio_count int;
  v_carencia   uuid[];
  v_trilha     uuid[];
BEGIN
  -- Idempotente: se já há lista para hoje, devolve e sai (não recalcula).
  SELECT count(*) INTO v_existe
    FROM contatos_diarios
   WHERE coordenador_id = p_coordenador_id AND data = CURRENT_DATE;
  IF v_existe > 0 THEN
    RETURN QUERY
      SELECT * FROM contatos_diarios
       WHERE coordenador_id = p_coordenador_id AND data = CURRENT_DATE;
    RETURN;
  END IF;

  -- (a) Extras (estágio 3 sorteados): ALÉM dos 20.
  INSERT INTO contatos_diarios
    (coordenador_id, professor_id, data, origem, estagio, dias_bloqueio, aulas_pendentes)
  SELECT p_coordenador_id, (e->>'professor_id')::uuid, CURRENT_DATE, 'pendencia_extra',
         (e->>'estagio')::smallint, (e->>'dias')::int, (e->>'aulas')::int
    FROM jsonb_array_elements(COALESCE(p_extras, '[]'::jsonb)) e
  ON CONFLICT (coordenador_id, professor_id, data) DO NOTHING;

  -- (b) Prioridade (estágio 2 do próprio grupo): topo dos 20.
  INSERT INTO contatos_diarios
    (coordenador_id, professor_id, data, origem, estagio, dias_bloqueio, aulas_pendentes)
  SELECT p_coordenador_id, (pr->>'professor_id')::uuid, CURRENT_DATE, 'pendencia_prioridade',
         (pr->>'estagio')::smallint, (pr->>'dias')::int, (pr->>'aulas')::int
    FROM jsonb_array_elements(COALESCE(p_prioridade, '[]'::jsonb)) pr
  ON CONFLICT (coordenador_id, professor_id, data) DO NOTHING;

  SELECT count(*) INTO v_prio_count
    FROM contatos_diarios
   WHERE coordenador_id = p_coordenador_id AND data = CURRENT_DATE
     AND origem = 'pendencia_prioridade';

  -- (c) Preenche o restante dos 20 com a regra normal — mais tempo sem contato,
  --     excluindo bloqueados (p_excluir_normal), quem já entrou hoje, quem
  --     recebeu e-mail nos últimos 15 dias (email_carencia), quem está com a
  --     trilha aberta (wp_trilha_aberta) e quem teve
  --     agendamento nos últimos 30 dias (mesmos 3 sinais de gerar_contatos_dia).
  IF p_limite - v_prio_count > 0 THEN
    v_carencia := ARRAY(SELECT ec.professor_id FROM email_carencia() ec);
    v_trilha   := ARRAY(SELECT t.professor_id FROM wp_trilha_aberta() t);

    INSERT INTO contatos_diarios (coordenador_id, professor_id, data, origem)
    SELECT p_coordenador_id, p.id, CURRENT_DATE, 'normal'
    FROM professores p
    WHERE p.status = 'ativo' AND p.coordenador_id = p_coordenador_id
      AND NOT (p.id = ANY (COALESCE(p_excluir_normal, '{}'::uuid[])))
      AND NOT (p.id = ANY (v_carencia))
      AND NOT (p.id = ANY (v_trilha))
      AND NOT EXISTS (
        SELECT 1 FROM contatos_diarios cd0
        WHERE cd0.coordenador_id = p_coordenador_id AND cd0.data = CURRENT_DATE
          AND cd0.professor_id = p.id
      )
      AND NOT EXISTS (
        SELECT 1 FROM reuniao_professores rp
        JOIN reunioes r ON r.id = rp.reuniao_id
        WHERE rp.professor_id = p.id
          AND rp.status = 'realizada'
          AND r.data >= (CURRENT_DATE - INTERVAL '30 days')
      )
      AND NOT EXISTS (
        SELECT 1 FROM professor_acompanhamento pa
        WHERE pa.professor_id = p.id
          AND pa.reuniao_ultima IS NOT NULL
          AND pa.reuniao_ultima >= (CURRENT_DATE - INTERVAL '30 days')
      )
      AND NOT EXISTS (
        SELECT 1 FROM agenda_inscricoes ai
        JOIN agenda_horarios ah ON ah.id = ai.horario_id
        WHERE ai.professor_id = p.id
          AND ai.status = 'confirmada'
          AND ah.data_hora >= (CURRENT_DATE - INTERVAL '30 days')
      )
    ORDER BY (
      SELECT max(cd.data) FROM contatos_diarios cd
       WHERE cd.professor_id = p.id AND cd.enviado
    ) ASC NULLS FIRST, p.nome ASC
    LIMIT (p_limite - v_prio_count)
    ON CONFLICT (coordenador_id, professor_id, data) DO NOTHING;
  END IF;

  RETURN QUERY
    SELECT * FROM contatos_diarios
     WHERE coordenador_id = p_coordenador_id AND data = CURRENT_DATE;
END;
$function$;

-- CREATE OR REPLACE preserva os grants; repetidos aqui para o arquivo valer sozinho.
REVOKE ALL ON FUNCTION gerar_contatos_dia(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION gerar_contatos_dia(uuid) TO authenticated;
REVOKE ALL ON FUNCTION gerar_contatos_dia_batch(uuid, jsonb, jsonb, uuid[], int) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION gerar_contatos_dia_batch(uuid, jsonb, jsonb, uuid[], int) TO service_role;
