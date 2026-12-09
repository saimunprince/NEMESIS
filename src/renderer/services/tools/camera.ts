import { fail, type ToolSpec } from './types';
import { lookThroughCamera, type LookError } from '../cameraLook';

/** What the brain is told when no photo came, so it can say so plainly. */
const WHY: Record<LookError, string> = {
  locked: 'Jarvis is locked, so the camera stays off. Ask them to unlock Jarvis first.',
  denied: 'Camera permission was refused on this PC. They can allow it in Windows camera privacy settings.',
  missing: 'No camera was found on this PC.',
  busy: 'Another app is using the camera right now. They can close it and ask again.',
  virtual: 'Only a phone or virtual camera is connected; it is used only once they choose it under Awareness › Camera.',
  black: 'The photo came out all black: the lens may be covered or the camera shutter closed.',
  no_frame: 'The camera gave no picture.',
  failed: 'The camera did not work.',
};

/**
 * `look_at_camera` → one webcam photo, on request (services/cameraLook.ts). The camera flag and a
 * preview are on screen while it is taken; the camera is off again before the photo is sent; the
 * photo goes only to this brain and is not saved.
 */
export const lookAtCamera: ToolSpec = {
  name: 'look_at_camera',
  description:
    "Take ONE photo with the user's webcam and see it: use it only when they ask you, in this turn, to look at something they show "
    + 'or hold up ("what am I holding?", "read this label"). Never on your own. The camera light and an on-screen preview show while it '
    + 'is taken, the camera turns off right after, and the photo is not saved.',
  parameters: { type: 'object', properties: {} },
  async run(_args, { ipc }) {
    const result = await lookThroughCamera(ipc);
    if (!result.ok) return fail(`No photo was taken. ${WHY[result.error] ?? WHY.failed}`, 'Camera: no photo');
    return {
      ok: true,
      text: 'This is what their webcam sees right now (one photo, taken because they asked; it is not saved).',
      image: { data: result.data, mimeType: result.mimeType },
      summary: 'Looked through the camera',
    };
  },
};
