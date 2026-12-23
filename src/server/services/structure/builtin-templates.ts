import type { TemplateBody } from "@/shared/schemas/structure.ts";

// Built-in outline templates (PLN-018, ADR-046, ADR-086). Original wording written for this
// project. Templates named after well-known story structures (owner request, ADR-086) use
// only the method's widely used short beat names; every description is our own, and the
// names are for reference only (no affiliation with any author or publisher).

export interface BuiltinTemplate {
  id: `builtin:${string}`;
  name: string;
  description: string;
  body: TemplateBody;
}

const s = (title: string, summary: string) => ({ title, summary });
/** One chapter per beat: the beat as the chapter, with its scenes. */
const beat = (title: string, summary: string, scenes: { title: string; summary: string }[]) => ({
  title,
  summary,
  scenes,
});

export const BUILTIN_TEMPLATES: BuiltinTemplate[] = [
  {
    id: "builtin:three-act",
    name: "Three acts",
    description:
      "Beginning, middle and end: set up the world and the problem, raise the stakes, then resolve.",
    body: {
      acts: [
        {
          title: "Act one: the setup",
          summary: "Who the story is about, what they want, and what disturbs their world.",
          chapters: [
            {
              title: "",
              summary: "Show the main character in their everyday world.",
              scenes: [
                s("Everyday life", "What a normal day looks like, and what is missing from it."),
                s("A hint of trouble", "Something small suggests things are about to change."),
              ],
            },
            {
              title: "",
              summary: "The event that starts the story.",
              scenes: [
                s("The disruption", "An event the main character cannot ignore."),
                s("Reluctance", "Why they hesitate, and what it would cost to act."),
              ],
            },
            {
              title: "",
              summary: "The choice that commits them to the story.",
              scenes: [s("The decision", "They commit, and there is no easy way back.")],
            },
          ],
        },
        {
          title: "Act two: the confrontation",
          summary: "Trying, failing and learning; the problem grows harder.",
          chapters: [
            {
              title: "",
              summary: "A new situation, new allies and new opponents.",
              scenes: [
                s("New ground", "The rules of the new situation."),
                s("First attempts", "Early tries that half work."),
              ],
            },
            {
              title: "",
              summary: "A turning point in the middle that changes the goal or the stakes.",
              scenes: [s("The turn", "A discovery or reversal that changes everything.")],
            },
            {
              title: "",
              summary: "Pressure builds until the worst moment.",
              scenes: [
                s("Things fall apart", "Plans fail and relationships strain."),
                s("The lowest point", "All seems lost."),
              ],
            },
          ],
        },
        {
          title: "Act three: the resolution",
          summary: "Final confrontation and what changes because of it.",
          chapters: [
            {
              title: "",
              summary: "The final push.",
              scenes: [
                s("Regrouping", "What they learned, and the new plan."),
                s("The confrontation", "The decisive struggle."),
              ],
            },
            {
              title: "",
              summary: "The world after.",
              scenes: [s("Aftermath", "What has changed, and what it cost.")],
            },
          ],
        },
      ],
    },
  },
  {
    id: "builtin:four-parts",
    name: "Four parts",
    description:
      "The middle is split in two around a central turning point: reaction first, then action.",
    body: {
      acts: [
        {
          title: "Part one: setup",
          summary: "The world, the character and the call to change.",
          chapters: [{ title: "", summary: "", scenes: [s("Opening", ""), s("The call", "")] }],
        },
        {
          title: "Part two: reaction",
          summary: "The character responds to events without yet understanding them.",
          chapters: [
            { title: "", summary: "", scenes: [s("On the back foot", ""), s("Learning", "")] },
          ],
        },
        {
          title: "Part three: action",
          summary: "After the central turn the character takes charge.",
          chapters: [
            { title: "", summary: "", scenes: [s("Taking charge", ""), s("Setback", "")] },
          ],
        },
        {
          title: "Part four: resolution",
          summary: "The climax and the new normal.",
          chapters: [{ title: "", summary: "", scenes: [s("Climax", ""), s("New normal", "")] }],
        },
      ],
    },
  },
  {
    id: "builtin:seven-point",
    name: "Seven-point structure",
    description:
      "Plan backwards from the ending: hook and resolution as opposites, joined by two turns, two pinches and a midpoint.",
    body: {
      acts: [
        {
          title: "Act one",
          summary: "Start the character far from where they will end.",
          chapters: [
            beat("Hook", "The starting state: the opposite of the resolution.", [
              s("Where they start", "Show the character's situation, flaw or need at the outset."),
            ]),
            beat("First plot turn", "Something new enters and sets the story moving.", [
              s(
                "The new element",
                "A person, event or discovery that pushes them into the conflict.",
              ),
            ]),
          ],
        },
        {
          title: "Act two",
          summary: "Pressure, then a shift from reacting to acting, then more pressure.",
          chapters: [
            beat("First pinch", "The opposition shows its strength and forces a response.", [
              s("Pressure applied", "Things go wrong; the character must step up."),
            ]),
            beat("Midpoint", "The character stops reacting and starts acting.", [
              s("The shift", "A realisation or decision that changes their approach."),
            ]),
            beat("Second pinch", "The heaviest blow yet; plans collapse.", [
              s("Everything fails", "A loss or defeat that leaves them with nothing but resolve."),
            ]),
          ],
        },
        {
          title: "Act three",
          summary: "The final piece falls into place and the story pays off.",
          chapters: [
            beat("Second plot turn", "They find the last thing they need to win.", [
              s("The missing piece", "Knowledge, help or courage that makes the ending possible."),
            ]),
            beat("Resolution", "The ending state: the opposite of the hook.", [
              s("How it ends", "The climax and what the character has become."),
            ]),
          ],
        },
      ],
    },
  },
  {
    id: "builtin:save-the-cat",
    name: "Save the Cat! beat sheet",
    description:
      "Fifteen beats across four parts, from the opening image to the final image. Named for reference; descriptions are our own.",
    body: {
      acts: [
        {
          title: "Act one",
          summary: "The world before, the event that breaks it, and the choice to go.",
          chapters: [
            beat("Opening image", "A snapshot of the character's life before the story.", [
              s("Before", "One scene that captures the starting mood and problem."),
            ]),
            beat("Theme stated", "Someone hints at the lesson the character must learn.", [
              s("The hint", "A remark the character does not yet understand."),
            ]),
            beat("Set-up", "The everyday world, its people and what needs fixing.", [
              s("Everyday life", "Show what is lacking and who matters."),
              s("Stakes", "What the character stands to lose if nothing changes."),
            ]),
            beat("Catalyst", "The event that turns the character's life upside down.", [
              s("The disruption", "Something happens that cannot be ignored."),
            ]),
            beat("Debate", "Doubt: should they go, and can they?", [
              s("Hesitation", "Weighing the choice and its cost."),
            ]),
          ],
        },
        {
          title: "Act two, first half",
          summary: "A new world and the promise of the premise.",
          chapters: [
            beat("Break into two", "The character chooses to enter the new situation.", [
              s("The choice", "A decision made by the character, not forced on them."),
            ]),
            beat("B story", "A secondary relationship that carries the theme.", [
              s("A new bond", "Introduce the person who will help them change."),
            ]),
            beat("Fun and games", "Exploring the premise: what the reader came for.", [
              s("Exploring", "The new world in action, its delights and dangers."),
              s("Highs and lows", "Small wins and stumbles."),
            ]),
            beat("Midpoint", "A false victory or false defeat; the stakes rise.", [
              s("The turn", "Success or failure that changes the goal or raises the clock."),
            ]),
          ],
        },
        {
          title: "Act two, second half",
          summary: "Everything tightens until it breaks.",
          chapters: [
            beat("Bad guys close in", "Outside pressure grows while inner doubts return.", [
              s("Pressure", "The opposition regroups; the team frays."),
            ]),
            beat("All is lost", "The lowest moment; something or someone is lost.", [
              s("The loss", "A defeat that seems final."),
            ]),
            beat("Dark night of the soul", "Grief and reflection before the breakthrough.", [
              s("Rock bottom", "The character faces the truth about themselves."),
            ]),
          ],
        },
        {
          title: "Act three",
          summary: "The lesson learned, put into action.",
          chapters: [
            beat("Break into three", "The insight that shows the way forward.", [
              s("The answer", "Theme and B story combine into a new plan."),
            ]),
            beat("Finale", "The plan is carried out and the character proves they changed.", [
              s("Gathering", "Bring the allies together."),
              s("The final push", "The plan meets trouble; the character adapts."),
              s("Victory", "The problem is solved in a way only the changed character could."),
            ]),
            beat("Final image", "A mirror of the opening image, showing the change.", [
              s("After", "The new life, set against the old."),
            ]),
          ],
        },
      ],
    },
  },
  {
    id: "builtin:heros-journey",
    name: "The hero's journey",
    description:
      "Twelve stages in three movements: departure from the ordinary world, trials in the unknown, and the return home changed.",
    body: {
      acts: [
        {
          title: "Departure",
          summary: "Leaving the familiar behind.",
          chapters: [
            beat("The ordinary world", "The hero's normal life and what is missing from it.", [
              s("Home", "Show the everyday world and the hero's place in it."),
            ]),
            beat("The call to adventure", "A challenge or opportunity appears.", [
              s("The call", "News, a messenger or an event that invites change."),
            ]),
            beat("Refusal of the call", "Fear or duty holds the hero back.", [
              s("Holding back", "Why the hero says no, at first."),
            ]),
            beat("Meeting the mentor", "Someone offers guidance, a gift or courage.", [
              s("The mentor", "Advice, training or a token for the road."),
            ]),
            beat("Crossing the threshold", "The hero commits and enters the unknown.", [
              s("No way back", "The first step into the new world."),
            ]),
          ],
        },
        {
          title: "Initiation",
          summary: "Trials, allies and the central ordeal.",
          chapters: [
            beat("Tests, allies and enemies", "Learning the rules of the new world.", [
              s("First tests", "Challenges that reveal strengths and weaknesses."),
              s("Friends and foes", "Who can be trusted, and who cannot."),
            ]),
            beat("Approach to the inmost cave", "Preparing for the greatest danger.", [
              s("The approach", "Plans, doubts and the edge of the danger."),
            ]),
            beat("The ordeal", "The central crisis: a brush with death or defeat.", [
              s("The ordeal", "The hero faces their greatest fear."),
            ]),
            beat(
              "The reward",
              "Surviving brings a prize: an object, knowledge or reconciliation.",
              [s("The prize", "What the hero gains, and what it means.")],
            ),
          ],
        },
        {
          title: "Return",
          summary: "Bringing the change home.",
          chapters: [
            beat("The road back", "The hero sets out for home, often pursued.", [
              s("Pursuit", "Consequences of the ordeal follow the hero."),
            ]),
            beat("The resurrection", "A final test where everything learned is used.", [
              s("The final test", "The climax: the hero is transformed."),
            ]),
            beat("Return with the elixir", "Home again, bringing something that helps others.", [
              s("Home, changed", "How the hero and their world are different now."),
            ]),
          ],
        },
      ],
    },
  },
  {
    id: "builtin:freytag",
    name: "Freytag's pyramid",
    description:
      "Five dramatic parts rising to a climax and falling to the end: exposition, rising action, climax, falling action, resolution.",
    body: {
      acts: [
        {
          title: "Exposition",
          summary: "The setting, the characters and the situation before the conflict.",
          chapters: [
            beat("", "Introduce the world and the people in it.", [
              s("The world", "Where and when, and what is normal here."),
              s("The inciting moment", "The event that sets the conflict in motion."),
            ]),
          ],
        },
        {
          title: "Rising action",
          summary: "Complications build and tension climbs.",
          chapters: [
            beat("", "Each step raises the stakes.", [
              s("First complication", "The conflict takes shape."),
              s("Rising stakes", "Obstacles multiply and choices narrow."),
              s("Point of no return", "Events push towards the decisive moment."),
            ]),
          ],
        },
        {
          title: "Climax",
          summary: "The turning point: the moment of highest tension.",
          chapters: [
            beat("", "The decisive moment that changes the course of the story.", [
              s("The turning point", "The confrontation or choice everything led to."),
            ]),
          ],
        },
        {
          title: "Falling action",
          summary: "The consequences of the climax play out.",
          chapters: [
            beat("", "Loose ends begin to tie up.", [
              s("Consequences", "What the climax set in motion."),
              s("Last suspense", "A final uncertainty before the end."),
            ]),
          ],
        },
        {
          title: "Resolution",
          summary: "The conflict ends and a new order is set (or the catastrophe, in a tragedy).",
          chapters: [
            beat("", "The new normal.", [s("The ending", "How things stand once it is all over.")]),
          ],
        },
      ],
    },
  },
  {
    id: "builtin:blank-start",
    name: "Blank start",
    description: "One act with one chapter and one scene, ready to fill in.",
    body: {
      acts: [
        { title: "", summary: "", chapters: [{ title: "", summary: "", scenes: [s("", "")] }] },
      ],
    },
  },
];

export function builtinTemplate(id: string): BuiltinTemplate | undefined {
  return BUILTIN_TEMPLATES.find((template) => template.id === id);
}
