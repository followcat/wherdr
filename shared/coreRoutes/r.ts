// Core-mode routes added by v3 project management (WHR-364: Allow / Deny on a permission;
// WHR-306: an agent's question answered from Tasks to review or its conversation),
// and the snooze / resume at a limit's reset (WHR-768). See shared/coreRoutes.ts.
export default ['pm/permission', 'pm/answer', 'resume-at-reset'] as string[]
