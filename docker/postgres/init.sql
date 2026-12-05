-- One schema and one login role per service: a service can only touch its own schema.
-- Local/demo passwords only; deployments override via their own provisioning.
REVOKE ALL ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON DATABASE ph FROM PUBLIC;

CREATE ROLE runner_ro LOGIN PASSWORD 'runner_ro';
GRANT CONNECT ON DATABASE ph TO runner_ro;

DO $$
DECLARE
  svc text;
  sch text;
BEGIN
  FOR svc, sch IN SELECT * FROM (VALUES
      ('registration_svc', 'registration'),
      ('payments_svc', 'payments'),
      ('allocation_svc', 'allocation'),
      ('admitcards_svc', 'admitcards'),
      ('scanning_svc', 'scanning'),
      ('scoring_svc', 'scoring')) AS t(r, s)
  LOOP
    EXECUTE format('CREATE ROLE %I LOGIN PASSWORD %L', svc, svc);
    EXECUTE format('GRANT CONNECT ON DATABASE ph TO %I', svc);
    EXECUTE format('CREATE SCHEMA %I AUTHORIZATION %I', sch, svc);
    EXECUTE format('ALTER ROLE %I SET search_path = %I', svc, sch);
    -- read-only verification role used only by the scenario runner / invariant checkers
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO runner_ro', sch);
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA %I GRANT SELECT ON TABLES TO runner_ro', svc, sch);
  END LOOP;
END $$;
