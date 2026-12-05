import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// In development, proxy /api/<service>/ to a locally running edge (docker compose up → http://localhost:8080).
export default defineConfig({
  plugins: [react()],
  server: { proxy: { '/api': 'http://localhost:8080' } },
});
