import { WorkerEntrypoint } from 'cloudflare:workers';
import { handleCompanyHQ } from './platform-admin.js';
export { default } from './worker.js';

// The public default Worker never routes to this capability.
export class CompanyHQ extends WorkerEntrypoint {
  async fetch(request) {
    return handleCompanyHQ(request,this.env);
  }
}
