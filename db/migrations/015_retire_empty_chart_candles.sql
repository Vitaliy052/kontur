-- The old chart cache has no readers. Preserve any populated installation.
DO $$
BEGIN
  IF to_regclass(format('%I.chart_candles',current_schema())) IS NOT NULL THEN
    LOCK TABLE chart_candles IN ACCESS EXCLUSIVE MODE;
    IF NOT EXISTS (SELECT FROM chart_candles LIMIT 1) THEN
      DROP TABLE chart_candles;
    END IF;
  END IF;
END $$;
