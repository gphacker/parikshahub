import { mergeConfig } from 'vitest/config';
import shared from '../../vitest.shared.js';

export default mergeConfig(shared, { test: { env: { SERVICE_NAME: 'gateway-sim' } } });
