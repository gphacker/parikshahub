import { mergeConfig } from 'vitest/config';
import shared from '../../vitest.shared.js';

export default mergeConfig(shared, {
  test: {
    env: {
      SERVICE_NAME: 'scoring',
      DATABASE_URL: 'postgres://scoring_svc:scoring_svc@postgres:5432/ph_test',
    },
  },
});
