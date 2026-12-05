-- Run once per database (ph for the platform, ph_test for integration tests).
-- One schema per service, owned by that service's role: a service can only touch its own schema.
REVOKE ALL ON SCHEMA public FROM PUBLIC;
DO $$
DECLARE
  svc text;
  sch text;
BEGIN
  EXECUTE format('REVOKE ALL ON DATABASE %I FROM PUBLIC', current_database());
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO runner_ro', current_database());
  FOR svc, sch IN SELECT * FROM (VALUES
      ('registration_svc', 'registration'),
      ('payments_svc', 'payments'),
      ('allocation_svc', 'allocation'),
      ('admitcards_svc', 'admitcards'),
      ('scanning_svc', 'scanning'),
      ('scoring_svc', 'scoring')) AS t(r, s)
  LOOP
    EXECUTE format('GRANT CONNECT ON DATABASE %I TO %I', current_database(), svc);
    EXECUTE format('CREATE SCHEMA %I AUTHORIZATION %I', sch, svc);
    EXECUTE format('ALTER ROLE %I IN DATABASE %I SET search_path = %I', svc, current_database(), sch);
    -- read-only verification access for the scenario runner / invariant checkers
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO runner_ro', sch);
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA %I GRANT SELECT ON TABLES TO runner_ro', svc, sch);
  END LOOP;
END $$;
