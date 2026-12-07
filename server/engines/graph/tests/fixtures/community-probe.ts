import { buildGraph, serializeGraph } from '../../index';
import { COMMUNITY_INPUT, fileCommunities } from './community-input';

const result = buildGraph(COMMUNITY_INPUT);

process.stdout.write(
  JSON.stringify({
    communities: fileCommunities(result.graph),
    serialized: serializeGraph(result),
  }),
);
