import { mergeConfig } from 'vitest/config';
import shared from '../vitest.shared.js';

// Scenarios drive the live stack, so they get far longer than unit tests.
export default mergeConfig(shared, { test: { testTimeout: 300_000, env: { SERVICE_NAME: 'runner' } } });
