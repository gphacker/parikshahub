import { mergeConfig } from 'vitest/config';
import shared from '../../vitest.shared.js';

export default mergeConfig(shared, {
  test: {
    env: {
      SERVICE_NAME: 'allocation',
      DATABASE_URL: 'postgres://allocation_svc:allocation_svc@postgres:5432/ph_test',
    },
  },
});
