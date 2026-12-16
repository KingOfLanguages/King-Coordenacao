-- ─────────────────────────────────────────────────────────────────────────────
-- Cron do lembrete de lançamento (20260820): segunda, quarta e sexta, 8h15 de
-- Brasília (11h15 UTC), logo depois da sincronização das 8h com o King. 8h45 é a
-- segunda tentativa; só chama a função se a primeira não deu certo.
--
-- Aplicar DEPOIS de publicar a função lembrete-lancamento. Com a configuração em
-- 'ensaio' (o padrão) ele só monta a lista.
--
-- Copia URL e Authorization do job king-kms-api-sync, como a 20260807 — nenhum
-- segredo entra no repositório. NÃO copiar do king-contatos-dia-gerar: a chave
-- de lá não bate e ele responde 401 desde antes de 15/12.
-- ─────────────────────────────────────────────────────────────────────────────

DO $$
DECLARE
  v_cmd  TEXT;
  v_novo TEXT;
BEGIN
  SELECT command INTO v_cmd FROM cron.job WHERE jobname = 'king-kms-api-sync';
  IF v_cmd IS NULL THEN
    RAISE EXCEPTION 'job king-kms-api-sync não existe — agende-o antes (20260703_cron_kms_api_sync.sql)';
  END IF;

  v_novo := replace(v_cmd, '/functions/v1/kms-api-sync', '/functions/v1/lembrete-lancamento');
  v_novo := regexp_replace(
    v_novo,
    '\)\s*AS request_id\s*;?\s*$',
    ') AS request_id WHERE public.lembrete_lancamento_precisa_rodar();'
  );
  IF position('lembrete-lancamento' IN v_novo) = 0 OR position('precisa_rodar' IN v_novo) = 0 THEN
    RAISE EXCEPTION 'comando de king-kms-api-sync fora do formato esperado';
  END IF;

  PERFORM cron.unschedule('king-lembrete-lancamento')
    WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'king-lembrete-lancamento');
  PERFORM cron.schedule('king-lembrete-lancamento', '15,45 11 * * 1,3,5', v_novo);
END;
$$;
