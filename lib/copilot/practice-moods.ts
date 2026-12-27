// The customers you can practise with. Used by the screen and by the prompt.
export const MOODS = {
  friendly: {
    label: "Friendly",
    hint: "Listens and answers your questions",
    prompt: "Relaxed and curious. You let them finish and you answer their questions. If the offer makes sense to you, you agree to a next step.",
  },
  busy: {
    label: "Busy",
    hint: "Short answers, little time",
    prompt: "In the middle of work. Your answers are very short. If they do not get to the point fast, you say you have to go. If you see a clear use for it, you agree to a short talk at another time.",
  },
  doubtful: {
    label: "Doubtful",
    hint: "Hard questions about price and trust",
    prompt: "You have had bad experiences with calls like this. You ask hard questions, one at a time: what it costs, how it really works, what the catch is, how they got your number. You agree to a next step only after two clear, honest answers.",
  },
  not_interested: {
    label: "Not interested",
    hint: "Says no first, and hangs up if you push",
    prompt: "Your first answer is that you are not interested. One clear benefit that fits your work makes you listen. If they only push, you say goodbye and hang up.",
  },
} as const
export type Mood = keyof typeof MOODS
export const isMood = (v: unknown): v is Mood => typeof v === "string" && Object.hasOwn(MOODS, v)

/** How many different business situations there are to pick from (see practice-customer.ts). */
export const SITUATIONS = 5
