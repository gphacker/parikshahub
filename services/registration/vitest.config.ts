import { mergeConfig } from 'vitest/config';
import shared from '../../vitest.shared.js';

export default mergeConfig(shared, {
  test: {
    env: {
      SERVICE_NAME: 'registration',
      DATABASE_URL: 'postgres://registration_svc:registration_svc@postgres:5432/ph_test',
    },
  },
});
