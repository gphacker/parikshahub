-- Cluster-wide login roles: one per service, plus a read-only role for the scenario runner. Local/demo passwords only.
CREATE ROLE runner_ro LOGIN PASSWORD 'runner_ro';
CREATE ROLE registration_svc LOGIN PASSWORD 'registration_svc';
CREATE ROLE payments_svc LOGIN PASSWORD 'payments_svc';
CREATE ROLE allocation_svc LOGIN PASSWORD 'allocation_svc';
CREATE ROLE admitcards_svc LOGIN PASSWORD 'admitcards_svc';
CREATE ROLE scanning_svc LOGIN PASSWORD 'scanning_svc';
CREATE ROLE scoring_svc LOGIN PASSWORD 'scoring_svc';
