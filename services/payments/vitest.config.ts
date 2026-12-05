import { mergeConfig } from 'vitest/config';
import shared from '../../vitest.shared.js';

export default mergeConfig(shared, {
  test: {
    env: {
      SERVICE_NAME: 'payments',
      DATABASE_URL: 'postgres://payments_svc:payments_svc@postgres:5432/ph_test',
    },
  },
});
