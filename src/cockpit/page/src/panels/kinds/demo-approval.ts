// An Approval sample. the cockpit's Acts.cs Demo() has no approval case (it only appears when the core sends a scene with an Ask part),
// so this sample is built from Guardian.cs wording: the "mail.send" capability ("send an email", irreversible) and the reason the
// Guardian gives for it. The Key is a made-up Guardian-style id; approving it in demo mode reaches no core.
import { S } from '../../strings';
export function demoApproval(): { Demo: boolean; Ask: string; Detail: string; Key: string } {
  return { Demo: true, Ask: S.demo.approval.ask, Detail: S.demo.approval.detail, Key: 'apr_demo' };
}
