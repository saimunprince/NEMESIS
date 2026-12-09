import { switchInterpreter, type InterpreterProblem } from '../interpreter';
import { fail, ok, type ToolSpec } from './types';

const WHY: Record<Exclude<InterpreterProblem, ''>, string> = {
  locked: 'Jarvis is locked, so the interpreter cannot start.',
  mic: 'The microphone could not be opened, so the interpreter did not start.',
  offline: 'The voice conversation is not running, so the interpreter did not start.',
  ptt: 'The interpreter needs open-mic listening; push-to-talk is on. The user can switch it off in Settings → Voice.',
  no_translator: 'This AI brain cannot run the interpreter. The user can choose another brain in Settings → AI brain.',
  classic: 'The interpreter works only with Jarvis Voice (new), not in the classic lane.',
  failed: 'The interpreter could not start.',
};

/** `interpreter_mode` → services/interpreter.ts (the voice session asks the engine, /beta/interpreter). */
export const interpreterMode: ToolSpec = {
  name: 'interpreter_mode',
  description:
    'Live interpreter between Bangla and English ("translate for me", "be my interpreter", "দোভাষী হও"). ' +
    'on:true starts it: from then on everything the microphone hears is translated into the other language and spoken, ' +
    'and you do not hear the conversation until it ends. It ends when the user says "stop translating", presses Stop, or you call this with on:false. ' +
    'Nothing said while it is on is saved as a memory.',
  parameters: {
    type: 'object',
    properties: {
      on: { type: 'boolean', description: 'true to start interpreting, false to stop.' },
    },
    required: ['on'],
  },
  async run(args) {
    const on = args.on === true;
    const result = await switchInterpreter(on);
    if (!on) return ok('The interpreter is off. You hear the user again.', 'Interpreter off');
    if (result.ok && result.on) {
      return ok(
        'The interpreter is on. Tell the user in one short sentence, in their language, that you will now translate between Bangla and English ' +
          'and that saying "stop translating" ends it. After that you will not hear the conversation.',
        'Interpreter on',
      );
    }
    const problem = (result.problem || 'failed') as Exclude<InterpreterProblem, ''>;
    return fail(WHY[problem] ?? WHY.failed, 'Interpreter did not start');
  },
};
