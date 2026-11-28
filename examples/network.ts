// Search the synced network (free: no LinkedIn calls), then message one person. dry_run shows what would be sent.
import { Linkkey } from '../src/index.ts';

const lk = new Linkkey();
for await (const p of lk.paginate('search_network', { company: 'Stripe', seniority: 'founder' }, { max: 20 })) {
  console.log(p.name, '·', p.headline);
}
const [first] = (await lk.searchNetwork({ company: 'Stripe', limit: 1 })).items ?? [];
if (first) console.log(await lk.sendMessage({ to: first.public_id, text: 'Hey! Quick question about Stripe.', dry_run: true }));
