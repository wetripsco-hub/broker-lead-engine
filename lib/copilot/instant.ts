// Answers that need no AI. Checked in this order; the first match wins, and the first
// nine get the number keys 1 to 9. Wording: keep it true to lib/copilot/facts.ts.

export interface LiveVars {
  /** Contact's first name; null when not known. */
  contact: string | null
  /** The caller's first name; null when not known. */
  me: string | null
  phone: string | null
  /** False when FMCSA does not show the broker's authority as active. */
  authorityActive: boolean
}

export interface ReadyLine {
  id: string
  /** Button text. */
  label: string
  say: string
  ask: string
  means: { en: string; ur: string }
}

interface Rule extends ReadyLine {
  match: RegExp
  not?: RegExp
  /** Short replies that only fit right after a certain question of ours. */
  reply?: { match: RegExp; after: RegExp }
}

const DEMO = "Give me 15 minutes on a screen share. We set up your free marketplace profile, and I build one real load with you in the software."
const WHICH = "Which one would help you most right now?"

const RULES: Rule[] = [
  {
    id: "remove",
    label: "Take me off",
    match: /\b(remove (me|us|my|our|this)|take (me|us|my (number|name)|our (number|name)|this number) off|stop calling|unsubscribe|(do not|don't|dont|never|quit) (ever )?call(ing)? (me|us|here|this number|my \w+|again|anymore)\b(?! (back )?(before|until|till|after|on|between|today|tomorrow|right now|now)\b)|do[- ]not[- ]call list)/,
    say: "Done, I'll remove you now. Sorry to bother you.",
    ask: "",
    means: { en: "They want no more calls. After the call, choose Do not call.", ur: "Woh aur calls nahi chahte. Call ke baad Do not call chunein." },
  },
  {
    id: "unclear",
    label: "Can't understand",
    match: /\b((can't|cant|cannot|can not|couldn't|couldnt|could not|didn't|didnt|did not|don't|dont) (really |quite )?(understand( (you|it|what|that|a word)|$)|hear you|catch that|get what you)|(can't|cant|couldn't|couldnt|could not|didn't quite|did not quite) (really )?get (it|you|that)\b|(you're|you are|youre|your phone is|the line is) (breaking up|cutting out|muffled)|hard to (hear|understand)|(speak|talk) (up|slower|louder)|slow down|say that again|what did you (just )?say)/,
    // Answered better by the reason for the call.
    not: /\bcalling (me |us )?(for|about)\b|\bwhy (are|did) you call/,
    say: "Sorry, let me slow down. I'm [me], from LoadLinkers. We help new brokers find freight agents and run their loads.",
    ask: "Can you hear me clearly now?",
    means: { en: "They could not hear or follow you. Slow down.", ur: "Unhein aap ki baat samajh nahi aayi. Aahista bolein." },
  },
  {
    id: "expensive",
    label: "Too expensive",
    match: /\b(too (high|expensive|pricey|steep)|too much (money|for)|that's too much|(pretty|very|really|so|kind of|kinda|bit|little|sounds|that's|thats|it's|its) expensive|can't afford|cant afford|can you (negotiate|go lower|do (any )?better)|negotiate|discount|(lower|better) price|cheaper)\b/,
    say: "Fair enough. You can start with the marketplace, that part is free. Then judge the software on one of your real loads.",
    ask: "Do you have 15 minutes tomorrow, morning or afternoon?",
    means: { en: "They think the price is too high.", ur: "Unhein qeemat zyada lag rahi hai." },
  },
  {
    id: "price",
    label: "Price",
    match: /\b(how much (is|are|does|do|would|will|for|you)\b|how much$|what (does|do|will|would) (it|this|that|you) (cost|charge|run)|what('s| is| are)? (the|your) (price|prices|pricing|cost|rate|rates|fee|fees)\b|(is|are) (it|this|that|there) (a )?(free|cost|fee|charge)|(monthly|per month|a month) (cost|fee|price)|pricing)/,
    not: /how much (time|longer|experience|freight)|how much (does|do|is|are) (the |a |your )?(insurance|bond|load)/,
    say: "Meeting freight agents is free. The software starts at $69 a month, with a 7-day free trial and no card.",
    ask: "Which one do you want to see first, the agents or the software?",
    means: { en: "They want to know the price.", ur: "Woh qeemat poochh rahe hain." },
  },
  {
    id: "loads",
    label: "Wants loads",
    match: /\b((get|give|find|send|offer|provide|have|got|sell|bring) (me |us |any |some |you |more )*(loads|freight|shippers|customers)\b|(need|want|looking for) (some |more |any )?(loads|freight|shippers))/,
    not: /\b(we|i|they) (already )?(don't |dont )?(have|got|get|find|sell|send|give|offer|provide)\b|if (i|we)|when (i|we)/,
    say: "We don't sell loads, but we can introduce you to freight agents. They work under your authority and get paid only on loads they bring. Joining is free.",
    ask: "Do you have any agents now, or is it just you?",
    means: { en: "They want business. Offer the agents, never promise loads.", ur: "Unhein kaam chahiye. Agents ki baat karein, loads ka wada na karein." },
  },
  {
    id: "not-interested",
    label: "Not interested",
    match: /\b(not (really |that |very )?interested|no interest|no,? thank(s| you)|(don't|dont|do not) need (it|that|this|one|any|anything)\b|not for (me|us))|^(no,? |yeah,? |nah,? )?(we're|we are|i'm|i am|were|im) (good|all set|fine|okay|ok)( (thanks|thank you|right now|for now))*$/,
    not: /how are you|how about you|how you doing|have a|use a/,
    say: "No problem. One thing before I go: meeting freight agents through us is free, and it works with any system.",
    ask: "Can I text you that link, or is it just too early?",
    means: { en: "They are saying no. Offer the free link once, then be polite.", ur: "Woh mana kar rahe hain. Aik dafa free link ka poochhein, phir adab se." },
  },
  {
    id: "software",
    label: "Has software",
    match: /\b((have|got|use|using|on|with|bought|run|running) (a |an |our |my |the |our own |another |this )*(system|software|tms|program|platform|ascend|ascendtms|tai|turvo|mcleod|aljex|rose rocket|revenova|brokerpro|broker pro|axon|truckbase|loadpilot)\b|already (have|got|use|using) (one|something|that))/,
    not: /(don't|dont|do not|didn't|not|never|no longer|haven't|without) (even |really |currently |yet )?(have|got|get|use|using|on|bought|run|running)\b|(do|does|did) you|\?$|looking for/,
    say: "Good, keep it. Our freight agents and our AI for carrier calls work with any system.",
    ask: "Which would help you more, new agents or someone to answer carrier calls?",
    means: { en: "They already use some software.", ur: "Unke paas pehle se software hai." },
  },
  {
    id: "busy",
    label: "Busy",
    match: /\b(in(to)? a meeting|(i'm|im|i am|we're|we are|kind of|kinda|really|little|bit|pretty|super|very) busy|call (me |us )?(back|later|another time|tomorrow|next week)|(not|isn't) a (good|great) time|(it's|its|is|yeah|yes)( kind of| kinda)? a bad time|^bad time|i'm driving|im driving|i am driving|on (the other|another) (line|call)|middle of something|can't talk|cant talk|gotta go|got to go|have to go)\b/,
    not: /not a bad time|isn't a bad time/,
    say: "No problem, I'll be quick.",
    ask: "Is later today or tomorrow morning better for you?",
    means: { en: "They have no time right now.", ur: "Abhi unke paas waqt nahi hai." },
  },
  {
    id: "email",
    label: "Send an email",
    match: /\b((send|shoot|drop) (me |us |over |it |that |something |the |some |an |a )*(e-?mail|info|information|details|brochure)\b|(just |can you |could you |please )?e-?mail (me|us|it|that)\b|(send|shoot) (it|that|something) (to|over|by|via|in)\b.*e-?mail)/,
    say: "Happy to. What is the best address?",
    ask: "If it looks useful, can I call you tomorrow to answer questions?",
    means: { en: "They want an email instead of talking now.", ur: "Woh abhi baat ki jagah email chahte hain." },
  },
  {
    id: "who",
    label: "Who is this?",
    match: /\b(who('s| is) (this|calling|that|speaking)|who (are|am i) (you|speaking|talking)|(how|where) did you (get|find) (my|our|this|me|us)|what company|who (are )?you with|where are you calling from|who do you (work for|represent))/,
    say: "This is [me] with LoadLinkers. We help new brokers meet freight agents, answer carrier calls and run their loads. I found you in the public FMCSA listing.",
    ask: "Have you moved your first load yet?",
    means: { en: "They want to know who you are.", ur: "Woh poochh rahe hain ke aap kaun hain." },
  },
  {
    id: "why",
    label: "Why calling?",
    match: /\b(what (are|were|is|r) (you|u|this) (guys )?(even )?calling (me |us |here )?(for|about)|what (is|was) (this|the|your) call (for|about)|(why|what) (are|did) you (guys )?call(ing)?( me| us| here)?$|why (are|did) you (guys )?call(ing)?\b|what('s| is) (the|your) (reason|purpose|point)|what do you want( from (me|us))?$|what('s| is) (this|it) (call )?(all )?about)/,
    say: "Sorry, I was not clear. I'm calling to help you grow. We introduce you to freight agents for free, our AI answers your carrier calls, and our software runs your loads.",
    ask: WHICH,
    means: { en: "They do not know why you are calling. Say what they get.", ur: "Unhein pata nahi ke aap ne call kyun ki. Batayein ke unhein kya milega." },
  },
  {
    id: "not-started",
    label: "Not started yet",
    match: /\b((still|just) (getting|waiting|working on|setting)\b.*(insurance|bond|authority|set ?up|paperwork|license|things|started)|waiting (on|for) (my |our |the )?(insurance|bond|authority|mc)|(haven't|havent|have not|not) (really |even |quite )?(started|moved (a|any|our|my)|(up and )?running|operating|operational|active)( yet)?|not (there|ready) yet|just (starting|getting started|started))/,
    say: "Then this is the right time. Once your authority is active, we introduce you to freight agents, and your system is ready for the first load.",
    ask: "What are you waiting for, the bond, the insurance, or your first customer?",
    means: { en: "They have not started moving loads yet.", ur: "Unhon ne abhi loads chalana shuru nahi kiya." },
  },
  {
    id: "first-load",
    label: "No load yet",
    match: /\b((looking|searching|hunting|waiting) for (my |our |a |the )(very )?(first )?load\b|(still|just) looking for (my |our |a |the )?first|(didn't|didnt|did not|haven't|havent|have not) (move|moved|book|booked|haul|hauled|run|done|do|had) (a |any |one |my |our |the )*(first )?loads?\b|no loads? (yet|so far))/,
    reply: {
      match: /\b((looking|searching) for (it|one|that)\b|(no|not),? (i |we )?(didn't|didnt|did not|haven't|havent|have not)\b|^(no,? )?not yet)/,
      after: /\b(moved?|booked?|hauled?|had) (your |a |any |the )*(first )?loads?\b/i,
    },
    say: "That's where most new brokers get stuck. We introduce you to freight agents who work under your authority and get paid only on loads they bring.",
    ask: "Are you looking for customers yourself, or do you want an agent to help?",
    means: { en: "They have no load yet. Offer the agents, never promise loads.", ur: "Unhon ne abhi pehla load nahi chalaya. Agents ki baat karein, load ka wada na karein." },
  },
  {
    id: "what",
    label: "What do you do?",
    match: /\b((tell|explain to|explain) ?(me|us)? (again )?what (exactly )?(you|you guys|your (company|software|product)|it|this) (exactly |actually )?(do|does|is|guys do|offer|sell)\b|what (exactly )?(do|does|is it) (you|you guys|your (company|software|product)|load ?linkers?) (guys )?(exactly |actually )?(do|offer|sell)\b|what are you selling\b|what('s| is|s)? (a |an |the |this )?(load ?-?(linkers?|lickers?|liquor|lincoln|link)|low ?-?(linkers?|lickers?|liquor))\b)/,
    say: "Three things for new brokers. We introduce you to freight agents for free, our AI answers your carrier calls, and our software runs your loads.",
    ask: WHICH,
    means: { en: "They want to know what LoadLinkers does.", ur: "Woh poochh rahe hain ke LoadLinkers kya karta hai." },
  },
  {
    id: "interested",
    label: "Interested",
    match: /\b(tell me (more|about it)|how (does|do|would|will) (it|this|that|you) work|what (does|do) (it|this|you) do\b|(sounds|that's|thats) (good|great|interesting)|(i'm|im|i am|we're|might be|would be|be|yeah|yes) interested|show me|sign me up|i('d| would) (like|love) to (see|try|know))/,
    say: DEMO,
    ask: "Does tomorrow morning or afternoon work better?",
    means: { en: "They want to hear more. Get a time.", ur: "Woh mazeed janna chahte hain. Waqt tay karein." },
  },
]

const normal = (s: string) =>
  s.toLowerCase().replace(/[’‘]/g, "'").replace(/[^a-z0-9'?\s-]/g, " ").replace(/\s+/g, " ").trim()

/** Fills [me]; shown as "[your name]" when the caller's name is not known. */
function fill(line: ReadyLine, v: LiveVars): ReadyLine {
  return { ...line, say: line.say.replace("[me]", v.me ?? "[your name]") }
}

export function instantLines(v: LiveVars): ReadyLine[] {
  return RULES.map((r) => fill({ id: r.id, label: r.label, say: r.say, ask: r.ask, means: r.means }, v))
}

/**
 * One ready answer by its id or button text, for a campaign of another brand. Its own words come
 * from that campaign's script; the LoadLinkers name is replaced in what is left.
 */
export function answerFor(idOrLabel: string, v: LiveVars, brand: string): ReadyLine | null {
  const want = normal(idOrLabel)
  const r = RULES.find((x) => normal(x.id) === want || normal(x.label) === want)
  if (!r) return null
  const own = (s: string) => s.replace(/LoadLinkers/g, brand)
  const say = r.id === "unclear" ? "Sorry, let me slow down. I'm [me], from LoadLinkers." : r.say
  return fill({ id: r.id, label: r.label, say: own(say), ask: r.ask, means: { en: own(r.means.en), ur: own(r.means.ur) } }, v)
}

/** The three offers: a step button each, shown at once when they pick one. */
const CHOICES: (Omit<ReadyLine, "means"> & { match: RegExp })[] = [
  {
    id: "agents",
    label: "Freight agents",
    match: /\b(agents?|loads?|freight|business|customers?|clients?|market ?place|the first|number one)\b/,
    say: "Joining is free. We check every agent, then introduce you. They work under your authority and get a share only on the loads they bring.",
    ask: "Do you want an agent with their own customers, or help covering your loads?",
  },
  {
    id: "ai-calls",
    label: "AI calls",
    match: /\b(calls?|calling|phones?|ai|the second|number two)\b/,
    say: "When you post a load, our AI answers every carrier call, day and night. It checks the carrier with FMCSA and sends you the offer to approve.",
    ask: "Who answers your carrier calls today, you or someone else?",
  },
  {
    id: "tms",
    label: "Software",
    match: /\b(software|system|tms|rate cons?|the (third|last)|number three)\b/,
    say: "It makes your rate con in one click, checks the carrier for you, and shows your profit on every load.",
    ask: "How do you make your rate cons today, by hand or in a system?",
  },
]

/** `weSaid`: our own words just before, for replies that mean nothing without the question. */
export function matchInstant(brokerSaid: string, weSaid = ""): string | null {
  const text = normal(brokerSaid)
  const plain = text.replace(/\?/g, "").replace(/\s+/g, " ").trim()
  for (const r of RULES) {
    if (r.match.test(plain) && !(r.not && r.not.test(text))) return r.id
    if (r.reply && r.reply.match.test(plain) && r.reply.after.test(weSaid)) return r.id
  }
  // They picked one of the three offers. A question or a "no" needs a real answer instead.
  if (/\bwhich (one |of (these|those) )?would help\b/i.test(weSaid) && !/\?$|\b(not|no|none|don't|dont|already|have|what|how|which|why)\b/.test(text)) {
    return CHOICES.find((c) => c.match.test(plain))?.id ?? null
  }
  return null
}

/** Buttons for the steps of the call. */
export function scriptLines(v: LiveVars): ReadyLine[] {
  const me = v.me ?? "[your name]"
  const hi = v.contact ? `Hi ${v.contact},` : "Hi,"
  const none = { en: "", ur: "" }
  return [
    {
      id: "opener",
      label: "Opener",
      say: `${hi} this is ${me} with LoadLinkers, on a recorded line. ${
        v.authorityActive ? "I saw your broker authority just went active." : "I found you in the public FMCSA listing."
      } We help new brokers with three things. We introduce you to freight agents who can bring you business, for free. Our AI answers your carrier calls, day and night. And our software runs your loads in one place.`,
      ask: WHICH,
      means: none,
    },
    ...CHOICES.map(({ match: _, ...line }) => ({ ...line, means: none })),
    { id: "demo", label: "Ask for demo", say: DEMO, ask: "Does tomorrow morning or afternoon work better?", means: none },
    { id: "lock", label: "Lock it in", say: "Great, let's lock in the time now. It takes 15 minutes, and your marketplace profile will be ready at the end.", ask: "What is the best email for the invite?", means: none },
    {
      id: "voicemail",
      label: "Voicemail",
      say: `${hi} this is ${me} with LoadLinkers. We introduce new brokers to freight agents for free, answer carrier calls with AI, and make simple software to run loads. ${
        v.phone ? `My number is ${v.phone}. ` : ""
      }I'll try you again. Have a good day.`,
      ask: "",
      means: none,
    },
  ]
}
