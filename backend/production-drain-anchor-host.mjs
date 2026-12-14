// Dedicated durable anchor host. No HTTP operations, even with admin credentials.
export {N99DrainAnchor} from './production-drain.mjs';
export default {fetch(){return new Response(null,{status:404,headers:{'Cache-Control':'no-store'}});}};
