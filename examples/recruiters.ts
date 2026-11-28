// The people hiring for a role at one or more companies.
import { Linkkey } from '../src/index.ts';

const lk = new Linkkey();
const team = await lk.waitForJob(await lk.findHiringTeam({ ask: 'the recruiter for technical product management at Anthropic and OpenAI' }));
console.dir(team, { depth: 4 });
