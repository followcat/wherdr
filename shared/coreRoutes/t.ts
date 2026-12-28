// Core-mode routes added by v3 project management (WHR-368: stop and resume a task; WHR-230: archived tasks). See shared/coreRoutes.ts.
// pm/agent-switch: Continue with another agent, a task's worker or reviewer on a usage limit (WHR-944); GET: the agents it accepts.
export default ['pm/task-stop', 'pm/task-move', 'pm/task-resume', 'pm/task-remove', 'GET pm/archived', 'pm/task-unarchive', 'GET pm/events', 'pm/agent-switch', 'GET pm/agent-switch'] as string[]
