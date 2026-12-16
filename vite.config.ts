/**
 * vite.config.ts
 *
 * Servidor de desenvolvimento em http://localhost:5173 com recarga automática.
 * Um middleware delega `/api` e `/api/*` para o handler compartilhado em `server/api.ts`:
 *   GET /api
 *   GET /api/status
 *   GET /api/health
 *   GET /api/conversas/todas?pagina=&porPagina=&incluirMensagens=&ordem=&status=&inicio=&fim=
 *   GET /api/conversas/todas/stream?incluirMensagens=&ordem=&status=&inicio=&fim=&limite=
 *   GET /api/conversas/:id
 *   GET /api/conversas/:id/pdf
 *   GET /api/conversas?filtro=&palavra=&inicio=&fim=
 *   GET /api/csv?modo=resumo|detalhado&filtro=&palavra=&inicio=&fim=
 *   GET /api/pdf?filtro=&palavra=&inicio=&fim=
 */

import { defineConfig, type Plugin } from 'vite';
import { tratarRequisicaoApi } from './server/api.ts';

function apiConversas(): Plugin {
  const middleware = (
    req: import('node:http').IncomingMessage,
    res: import('node:http').ServerResponse,
    next: () => void,
  ) => {
    if (!tratarRequisicaoApi(req, res)) next();
  };

  return {
    name: 'api-conversas',
    configureServer(server) {
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware);
    },
  };
}

export default defineConfig({
  plugins: [apiConversas()],
  server: {
    host: true, // localhost + IP da rede local (Network)
    port: 5173,
    strictPort: true,
    open: true,
    // Não observar CSVs gerados
    watch: { ignored: ['**/*.csv'] },
  },
});
