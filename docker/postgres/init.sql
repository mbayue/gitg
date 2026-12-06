-- Runs once, on first cluster initialization, connected to POSTGRES_DB (gitg).
-- Keeps development (gitg) and integration test (gitg_test) databases in lockstep.

CREATE EXTENSION IF NOT EXISTS vector;

SELECT 'CREATE DATABASE gitg_test'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'gitg_test')\gexec

\connect gitg_test

CREATE EXTENSION IF NOT EXISTS vector;
