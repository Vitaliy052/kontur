-- Pump tracking and cooldown can outlive the journal entry.
ALTER TABLE pump_episodes DROP CONSTRAINT pump_episodes_id_fkey;
