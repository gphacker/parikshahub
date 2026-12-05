import { mergeConfig } from 'vitest/config';
import shared from '../../vitest.shared.js';

export default mergeConfig(shared, {
  test: {
    env: {
      SERVICE_NAME: 'scanning',
      DATABASE_URL: 'postgres://scanning_svc:scanning_svc@postgres:5432/ph_test',
    },
  },
});
