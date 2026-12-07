// The limits of a `wherdr` block's `choices` and `questions` lines. The agents'
// instructions state the *_MAX_CHARS limits (shared/pm/uiGuide.ts, docs); the
// chat's parser (parseWherdrBlock in app/utils/markdown.ts) enforces the
// *_DRAWN_MAX_CHARS ones.
export const CHOICES_MIN = 1
export const CHOICES_MAX = 4
// Drawn limits sit above the told ones: agents often miss by a few characters,
// and one line over the limit turns the whole card into plain code.
export const CHOICE_MAX_CHARS = 80
export const CHOICE_DRAWN_MAX_CHARS = 120
export const QUESTION_CHOICES_MIN = 2
export const QUESTIONS_MAX = 8
export const QUESTION_MAX_CHARS = 200
export const QUESTION_DRAWN_MAX_CHARS = 250
