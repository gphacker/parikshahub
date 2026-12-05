import { mergeConfig } from 'vitest/config';
import shared from '../../vitest.shared.js';

export default mergeConfig(shared, {
  test: {
    env: {
      SERVICE_NAME: 'admit-cards',
      DATABASE_URL: 'postgres://admitcards_svc:admitcards_svc@postgres:5432/ph_test',
    },
  },
});
