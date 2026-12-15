// A test outside the primitives must not import the agent bridge.
import { createAgent } from '@ui-sdk/react/agent';

export const used = [createAgent];
