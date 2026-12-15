// A server module must not import UI SDK.
import { createAgent } from '@ui-sdk/core/agent';

export const used = [createAgent];
