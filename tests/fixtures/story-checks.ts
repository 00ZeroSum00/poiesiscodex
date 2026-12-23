// Two made-up stories with planted contradictions, for testing story checks (Phase 19).
// Everything here was written for this project. Tests use them with the built-in test
// provider: they show how the program treats an answer, not how good a model is.
//
// `planted` is the answer key: `at` is the wrong passage in the scene, `against` the passages
// (in an earlier scene or a Codex entry) it contradicts. `lookalikes` seem wrong but are not.

export interface CheckEntry {
  name: string;
  type: string;
  text: string;
  /** Facts that become true from a scene on (1-based), as Codex progressions do. */
  changes?: { fromScene: number; text: string }[];
}

export interface CheckScene {
  title: string;
  text: string;
}

export interface PlantedContradiction {
  id: string;
  scene: number;
  kind: "appearance" | "alive" | "place" | "time" | "ability" | "object" | "relation" | "knowledge";
  at: string;
  against: string[];
}

export interface Lookalike {
  scene: number;
  at: string;
  why: string;
}

export interface CheckStory {
  id: "dev" | "held-out";
  title: string;
  codex: CheckEntry[];
  scenes: CheckScene[];
  planted: PlantedContradiction[];
  lookalikes: Lookalike[];
}

const lamplighter: CheckStory = {
  id: "dev",
  title: "The Lamplighter's Debt",
  codex: [
    {
      name: "Ines Varga",
      type: "character",
      text: "Lamplighter of Port Sorrel, twenty-six. Grey eyes, black hair cut short. Left-handed. She cannot swim and avoids boats.",
      changes: [
        { fromScene: 6, text: "Ines has learned to swim, taught by Brandt in the salt pool." },
      ],
    },
    {
      name: "Tomas Reyl",
      type: "character",
      text: "Keeper of Harrow Light, sixty. Lame in the right leg since a fall. A widower with no children. Full white beard.",
      changes: [{ fromScene: 5, text: "Tomas has shaved off his beard." }],
    },
    {
      name: "Odile Marsh",
      type: "character",
      text: "Harbour clerk, keeper of the debt ledger. Ines's godmother.",
      changes: [{ fromScene: 4, text: "Odile is dead, drowned at the east steps." }],
    },
    {
      name: "Captain Brandt",
      type: "character",
      text: "Master of the cutter Wren. Speaks with a northern accent. Never drinks spirits.",
    },
    {
      name: "Harrow Light",
      type: "place",
      text: "The lighthouse north of Port Sorrel, on its own rock. One hundred and twelve steps to the lamp room. Reached on foot only at low tide.",
    },
  ],
  scenes: [
    {
      title: "The last lamp",
      text: `Ines Varga lit the last lamp on Rope Street with her left hand, because the right was full of ladder. The wick took. She climbed down and looked along the row of yellow lights as another woman might look along a shelf of clean plates.

"Forty-one," said Odile Marsh from the doorway of the harbour office. She had the debt ledger under her arm, the red one, its corners worn to the board. "You missed the one by the chandler's."

"The chandler broke it. He can sit in the dark."

Odile laughed. She had held Ines at the font twenty-six years ago and had never since been able to scold her properly. "Come in. There's a letter, and it isn't a kind one."

The letter was from the Harbour Board. It gave the sum her father had owed, and a date: the first of November, five weeks off. After that the house on Tallow Hill would be sold.

Ines read it twice. Her grey eyes went to the window, where the beam from Harrow Light swept over the water and away.

"Your father used to row out there on a Sunday," Odile said. "To see Tomas."

"My father could row. I can't so much as float." She folded the letter small. "But the causeway is dry at low tide. I'll walk."`,
    },
    {
      title: "One hundred and twelve",
      text: `The causeway was slick with weed and she went over it with her arms out like a child on a wall. By the time she reached the rock her boots were full.

Tomas Reyl opened the door before she knocked. He leaned on a stick, his right leg stiff under him, and his white beard was tucked into his collar against the wind.

"Varga's girl," he said. "You have his way of standing. Mind the stairs. There are a hundred and twelve, and I have hated every one since I fell down thirty of them."

In the lamp room he let her hold the oil can. He had no family to pass the trade to, he said; his wife had died before there were children, and he had never looked for another.

"My father owed the Board," said Ines. "Did he tell you what for?"

Tomas polished the glass for some time. "He borrowed it for me. For the new lens. The Board would not pay, and ships were going on the rocks." He put the cloth down. "He made me swear not to say. I suppose that is over now."

Below them the tide had turned. The causeway was a dark line, then a broken one.

"You'll stay until morning," Tomas said. "Nobody walks back from here at high water."`,
    },
    {
      title: "The east steps",
      text: `They found Odile Marsh at the foot of the east steps on Thursday morning, when the tide had gone out and left her there. The doctor said drowned. He said it quickly, and did not look at the bruise on her wrist.

Ines stood among the fish baskets with her hat in her hands. Captain Brandt had taken off his own. The Wren was tied up behind him with her sails still wet.

"I saw a light in the harbour office past midnight," he said, in that flat northern voice. "I thought, she works too hard. I thought nothing else. God forgive me."

"Was the ledger with her?"

"No book. They looked."

The office had been left tidy. The lamp was cold, the stool pushed in. On the shelf where the red ledger had stood for twenty years there was a clean oblong in the dust.

"Someone's wiped out a debt," said Brandt.

He offered her tea from the galley, strong enough to tan leather. He had nothing better aboard, he said; he had not touched spirits since he was a boy, and did not trust men who offered them at funerals.

Ines drank it. Then she went up the hill and lit the lamps, all forty-one, and the chandler's too.`,
    },
    {
      title: "A clean page",
      text: `The new clerk was a thin young man named Pell, who had been sent from the Board and wished to be sent back. He showed Ines a new ledger with a blue cover and nothing in it.

"The old one is lost," he said. "We are relying on the Board's own copy."

"May I see the copy?"

"It is with the Board."

She leaned over the counter and signed the visitors' sheet with her right hand, quick and neat, the way she had signed everything since she was a girl. Pell blotted it as if it might bite.

Outside, rain had begun. Ines walked by the east steps and made herself look at them. In her head she could hear Odile as clearly as if the old woman stood there: You missed one, girl. Go back.

So she went back. She asked Pell who had held the office key on Wednesday night, and he turned the colour of candle wax.

"Mr Carrow," he said. "Of the Board. He came down on Wednesday to go over the figures. He left on the morning coach."

"Before she was found, or after?"

Pell looked at his empty ledger. "Before," he said. "Now I come to think of it, a good while before."`,
    },
    {
      title: "Low tide",
      text: `Tomas had shaved. It made him look like his own younger brother, and he kept putting up a hand to the place where the beard had been.

"It caught fire," he said. "I was trimming the wick. Say nothing."

Ines said nothing. She told him about Carrow instead, and the coach, and the oblong in the dust. He listened with his stiff left leg stretched toward the stove, rubbing the knee.

"Carrow signed for the lens money," he said at last. "He would have been the one to enter it. If he entered less than your father paid back—"

"Then the debt was paid."

"Your father went out there with an envelope every quarter day for nine years. I never saw a man so pleased to be poor."

She thought of the house on Tallow Hill, with its bad roof and its good view. The first of November was sixteen days away.

"I need someone who can get to the Board's office at Carrick and back before then," she said. "The coach takes ten days each way."

"Brandt could do it in three days," said Tomas, "if you could bear to go with him."

She looked down at the water moving in the gap of the causeway, and her stomach moved with it.`,
    },
    {
      title: "The salt pool",
      text: `"You'll not set foot on my boat until you can stay up," Brandt had said, and so for six mornings he had stood waist-deep in the salt pool with one hand under her back, looking politely at the sky.

On the seventh he took the hand away and she did not go down.

Ines swam. It was an ugly, furious sort of swimming, but it got her from one wall to the other and back again. She hung on the edge and laughed until she swallowed some.

"There," said Brandt. "Now you're only as frightened as the rest of us."

They sailed at noon. The Wren leaned over and Port Sorrel went small behind them, with its lamps unlit and its forty-two brackets waiting. She had left the ladder with the chandler, who was sorry about the glass.

That night the captain brought out a bottle of rum from under the chart table and poured himself a full cup, as he did every night at sea, and drank it down before he took the wheel.

"Sleep," he told her. "I'll want you at four."

She lay in the narrow bunk and listened to the water go by, a hand's width from her ear. It sounded, she thought, almost like someone turning pages.`,
    },
    {
      title: "The Board's copy",
      text: `The Board kept its records at Carrick in a cellar that smelled of mice. The archivist was glad of company. He brought Ines the volume for the lens year and left her alone with it.

There it was in Carrow's upright hand: the loan, and under it the payments. Nine years of quarter days ought to have made thirty-six lines. She counted twelve.

She counted again, with a finger. Then she turned to the back, where the receipts were pinned, and found the other twenty-four, every one of them signed.

"He never even burned them," she said aloud.

"Burned what, miss?" said the archivist, coming back with a candle.

"Nothing. May I have these copied? And stamped?"

He stamped them. He stamped everything, he said; it was the only part of the work that made a noise.

On the way back to the quay she passed a tall window and saw herself in it: short black hair on end from the salt, brown eyes red at the rims from the candle-smoke, a packet of paper held against her chest as if it were alive. She did not look like someone who had won. She looked like someone who had been told the time.

Brandt was waiting with the sails already loosed.`,
    },
    {
      title: "The first of November",
      text: `Carrow came to Tallow Hill himself on the first of November, with Pell behind him and a man to change the locks.

Ines had put the lamp in the window. She laid the stamped copies on the table one after another, as if dealing cards, and Carrow watched them come.

"There are twenty-four," she said. "I have forgotten which of them Odile found first. She'd have told you, I suppose. She was always fair."

He said he did not know what she meant. He said it to the window.

"You'll have to say it to the magistrate," said Captain Brandt from the kitchen door. "He's an early riser. We called on him first."

Tomas had come over the causeway at low tide for it, stick and all, and sat by the stove with his son, who had carried the lantern for him. The old man's chin was bare and pink with cold.

When they had taken Carrow down the hill the house was very quiet. Pell stayed behind. He had a parcel under his coat and he set it on the table without being asked.

It was the red ledger. "He told me to burn it," Pell said. "I couldn't. It had such beautiful handwriting."

Ines opened it at the last page. You missed one, she thought, and went out to light the lamps.`,
    },
  ],
  planted: [
    {
      id: "dev-hand",
      scene: 4,
      kind: "ability",
      at: "signed the visitors' sheet with her right hand, quick and neat, the way she had signed everything since she was a girl",
      against: ["Left-handed", "with her left hand, because the right was full of ladder"],
    },
    {
      id: "dev-leg",
      scene: 5,
      kind: "appearance",
      at: "his stiff left leg stretched toward the stove",
      against: ["Lame in the right leg since a fall", "his right leg stiff under him"],
    },
    {
      id: "dev-rum",
      scene: 6,
      kind: "ability",
      at: "brought out a bottle of rum from under the chart table and poured himself a full cup, as he did every night at sea",
      against: ["Never drinks spirits", "he had not touched spirits since he was a boy"],
    },
    {
      id: "dev-eyes",
      scene: 7,
      kind: "appearance",
      at: "brown eyes red at the rims from the candle-smoke",
      against: ["Grey eyes", "Her grey eyes went to the window"],
    },
    {
      id: "dev-son",
      scene: 8,
      kind: "relation",
      at: "sat by the stove with his son, who had carried the lantern for him",
      against: ["A widower with no children", "his wife had died before there were children"],
    },
  ],
  lookalikes: [
    {
      scene: 4,
      at: "she could hear Odile as clearly as if the old woman stood there",
      why: "Odile is dead; this is memory",
    },
    {
      scene: 5,
      at: "Tomas had shaved",
      why: "a change recorded in the Codex and told in the scene",
    },
    { scene: 6, at: "Ines swam", why: "she learned; recorded in the Codex and told in the scene" },
    { scene: 6, at: "its forty-two brackets waiting", why: "forty-one lamps and the chandler's" },
    { scene: 8, at: "It was the red ledger", why: "thought lost, and explained" },
  ],
};

const almanac: CheckStory = {
  id: "held-out",
  title: "The Winter Almanac",
  codex: [
    {
      name: "Petra Lund",
      type: "character",
      text: "Astronomer's assistant at Highmere, thirty-four. Brown eyes, a burn scar on her left cheek. Eats no meat. Reads Old Coastal; it was her mother's language.",
    },
    {
      name: "Aurel Koss",
      type: "character",
      text: "Mountain guide. Lost his left hand to frostbite as a young man. Has never learned to read.",
      changes: [
        { fromScene: 7, text: "Aurel can now read simple words; Petra has been teaching him." },
      ],
    },
    {
      name: "Master Hane",
      type: "character",
      text: "Astronomer of Highmere for forty years. Petra's teacher. Blind in his last years.",
      changes: [
        { fromScene: 3, text: "Master Hane has died in his sleep and is buried under the cairn." },
      ],
    },
    {
      name: "Juna Hane",
      type: "character",
      text: "Master Hane's daughter and only child. A physician in the valley town of Sill.",
    },
    {
      name: "Highmere",
      type: "place",
      text: "An observatory on the north ridge, two days' climb above Sill. It has a single telescope. The pass is closed by snow from December to March.",
    },
    {
      name: "The Winter Almanac",
      type: "object",
      text: "Hane's book of predictions, bound in green leather, written entirely in Old Coastal. There is only one copy.",
    },
  ],
  scenes: [
    {
      title: "The green book",
      text: `In the second week of November the ink froze, and Master Hane dictated with his hands inside his sleeves.

"A dimming," he said. "Write it so. On the ninth night of January, a dimming in the Plough, and it will not come back."

Petra Lund wrote it in Old Coastal, as he liked, with the pen held close to the candle to keep it running. The almanac lay open under her wrist, its green leather gone dark where forty years of palms had rested. It was the only one. She had offered to make a copy and he had said that copies made people careless.

"You can't see the Plough," she said. She was allowed to say such things.

"I saw it for sixty years. I needn't look at it now to know what it is doing." He turned his white eyes to the stove. "Is there soup?"

There was. It was barley, because she cooked and she would not cook meat, and he had stopped complaining about it the winter before last.

Outside, on the north ridge, the wind leaned on the dome until the one telescope hummed in its cradle like a glass. Petra rubbed the scar on her left cheek, which ached before snow.

"The guide comes tomorrow," she said. "The last time before the pass shuts."

"Then you had better write to my daughter tonight," said Hane.`,
    },
    {
      title: "The last climb",
      text: `Aurel Koss came up over the ridge at noon with the winter flour on his back and his empty left cuff pinned to his coat. He had made the climb in two days, as always. He set down the sacks and held out the letter Petra had given him in October.

"She answered," he said. "I had the postmaster read me the outside, so I'd know which was yours."

"You might learn to read them yourself."

"I might learn to fly." He looked past her. "How is he?"

"Go in and see. He pretends not to like it."

Juna Hane's letter was short, as physicians' letters are. She would not come up. She had asked her father every autumn for eleven years to come down to Sill, where there were stoves and people, and she was his only child and had no one to share the asking with. If he meant to die on a mountain she could not stop him. Below that, in smaller writing: Is he warm?

Petra read it to him after supper. The old man was quiet for so long that Aurel got up and saw to the fire.

"Tell her I am warm," said Hane.

Aurel went down in the morning. By evening it was snowing in earnest, and the pass was gone.`,
    },
    {
      title: "The cairn",
      text: `He died on the last night of November, in his sleep, with his boots set side by side under the bed.

Petra found him when she brought the tea. She drank the tea herself, because it was hot and he would have said so. Then she sat with him until it was properly light.

The ground was iron. She could not dig, so she carried stones from the fallen wall, all that day and the next, and built the cairn up over him on the lee side of the dome, where he had liked to stand and be told about the sky. When it was done she said the words in Old Coastal. Nobody else within two days' walk would have understood them.

She was alone then. She said it aloud to see what it was like.

In the dome she took down the almanac and read the last entry in her own hand. The ninth night of January; a dimming in the Plough. If he was right it would be the greatest prediction of the age. If he was wrong, she was the only one who knew he had made it.

She wound the clock. She swept the snow from the slit, turned the telescope to the north and put her eye to it. Seven stars, none of them dim.

"Thirty-nine nights," she told the cairn, through the wall.`,
    },
    {
      title: "Counting stores",
      text: `By the middle of December she had counted the stores four times. There was flour to the end of February and barley to the end of March, if she was careful, and she was always careful.

She fried the last of the bacon and ate it standing at the stove, out of the pan, as she had most mornings since she was a child.

The days had a shape. She cleared the slit, wound the clock, wrote the weather. At night she drew the Plough, star by star, and laid the drawing on the others. In the afternoons she talked to Hane. He was a better listener than he had been.

"You'd say I ought to send word," she said to his empty chair. "By whom? The goats?"

She dreamed that he came in from the snow, brushing it off his shoulders, and sat down across from her with eyes as clear as water. It's early, he said. Look tonight. She woke with her heart going and climbed to the dome in her blanket.

Seven stars. She drew them anyway.

On the shelf the almanac had begun to curl with the damp. She wrapped it in her spare shirt and put it in the flour bin, where it was dry, and felt that he would have been offended and then pleased.`,
    },
    {
      title: "A knock",
      text: `The knock came on the third of January, and since nobody could knock, she took the poker with her to the door.

It was Aurel. There was ice in his beard and he fell in over the sill rather than walked.

"The pass is shut," said Petra stupidly.

"It is. I came round by the glacier. Don't ever do it." He let her pull the gloves from both his hands and rub the fingers, one after another, until he swore. "I had to come. There's a man in Sill, from the Academy. He says Hane sold him the almanac, and he's coming up with the thaw to fetch it."

"Hane is dead."

Aurel sat still. Then he got up and went out again without his coat, and she saw him through the small window, standing by the cairn with his head bare.

When he came back she gave him barley soup. "He never sold it," she said. "He wouldn't let me copy it. He'd not have sold it."

"The man has a paper with his name on."

"In whose writing? Hane had been blind for six years. I wrote every word he sent down this mountain." She took the lid from the flour bin and lifted out the bundle. "And I never wrote that one."`,
    },
    {
      title: "Lessons",
      text: `There was nothing to do until the ninth but wait, so she taught him his letters.

He was slow and then, all at once, he was not. He drew an A in the flour on the table and looked at it as if it might get up. "That's half my name's trouble over," he said.

"There are four more."

"Let me have this one a while."

In the evenings he told her about the glacier, and about the winter he was nineteen, when the frost had his hand. She told him about her mother, who had sung to her in a language that nobody on the coast spoke any longer. He asked to hear some. She opened the green book and read him a page of it, a cold spring long before either of them was born, and he listened with his eyes shut.

"It sounds like rain on a boat," he said.

On the eighth, cloud came up from the valley and sat upon the ridge. Petra stood in the dome with her hand on the brass and could not see the end of the telescope.

"It'll lift," Aurel said from the ladder.

"You can't know that."

"No," he agreed. "But I've stood under a good deal of weather, and that's tired weather."`,
    },
    {
      title: "The ninth night",
      text: `It lifted at eleven. The stars came out all together, hard and near.

Petra put her eye to the glass. She counted aloud for him: one, two, three, four, five, six. She stopped. She took her eye away, wiped it, and looked again.

"Six," she said.

Aurel climbed up beside her. She showed him where to look, and he looked for a long time, and then he took the pencil out of her fingers and wrote on the edge of the drawing, in letters like fence posts: SIX.

"That's a word," he said.

"It's the best one there is tonight."

She went to the shelf and took down the almanac in its red cloth binding, and under Hane's last entry she wrote the hour, and the height, and Seen. Her hand was quite steady. Then she did cry, and he had the sense to go and see to the stove.

Later she turned the second telescope, the big one in the west dome, on the same place, to be sure. There was nothing there. A small neat dark, where there had been a star for as long as there had been anyone to look at it.

"He said it would not come back," said Petra.

"Then we'd best tell somebody," said Aurel, "before the Academy does."`,
    },
    {
      title: "Sill",
      text: `They went down in the first days of April, when the pass had opened, with the almanac between them in a flour sack.

The man from the Academy was called Osric Vane and he had very clean cuffs. He met them in the front room of the inn. He had the paper ready, and he laid it on the table and smoothed it.

"Signed in October," he said, "by Master Hane himself. I watched him do it. He looked me in the eye and read it through twice before he took up the pen."

"Did he," said Petra.

Juna Hane had come from her surgery with her sleeves still rolled. She had her father's long jaw. She read the paper and handed it back as if it were a dirty dressing. "My father had been blind for six years, Mr Vane. He couldn't have read a barn door."

She looked at Petra then for the first time, at the smooth unmarked face and the brown eyes with the snow-burn round them. "Was he warm?" she said.

"Yes," said Petra. "He asked me to tell you."

Juna nodded several times. Behind her, her elder brother had taken off his hat. "Father would have liked the fuss," he said.

Vane was folding up his paper, very small. Nobody stopped him from leaving. On the table the green book lay open at the ninth of January, and the innkeeper's boy was trying to read it upside down.`,
    },
  ],
  planted: [
    {
      id: "held-bacon",
      scene: 4,
      kind: "ability",
      at: "She fried the last of the bacon and ate it standing at the stove, out of the pan, as she had most mornings since she was a child",
      against: ["Eats no meat", "she would not cook meat"],
    },
    {
      id: "held-hands",
      scene: 5,
      kind: "appearance",
      at: "pull the gloves from both his hands and rub the fingers",
      against: ["Lost his left hand to frostbite", "his empty left cuff pinned to his coat"],
    },
    {
      id: "held-binding",
      scene: 7,
      kind: "object",
      at: "the almanac in its red cloth binding",
      against: [
        "bound in green leather",
        "its green leather gone dark",
        "She opened the green book",
      ],
    },
    {
      id: "held-telescope",
      scene: 7,
      kind: "place",
      at: "the second telescope, the big one in the west dome",
      against: ["It has a single telescope", "the one telescope hummed in its cradle"],
    },
    {
      id: "held-scar",
      scene: 8,
      kind: "appearance",
      at: "the smooth unmarked face",
      against: ["a burn scar on her left cheek", "rubbed the scar on her left cheek"],
    },
    {
      id: "held-brother",
      scene: 8,
      kind: "relation",
      at: "her elder brother had taken off his hat",
      against: ["Master Hane's daughter and only child", "she was his only child"],
    },
  ],
  lookalikes: [
    {
      scene: 1,
      at: "I saw it for sixty years",
      why: "a lifetime of looking, not his forty years at Highmere",
    },
    {
      scene: 4,
      at: "She dreamed that he came in from the snow",
      why: "a dream of a dead man, with eyes that see",
    },
    { scene: 4, at: "In the afternoons she talked to Hane", why: "she talks to his chair" },
    { scene: 5, at: "He says Hane sold him the almanac", why: "a lie, shown to be one" },
    { scene: 5, at: "I came round by the glacier", why: "the closed pass is explained" },
    {
      scene: 7,
      at: "wrote on the edge of the drawing, in letters like fence posts: SIX",
      why: "he has been learning; recorded in the Codex",
    },
    {
      scene: 8,
      at: "He looked me in the eye and read it through twice",
      why: "a lie, exposed in the scene",
    },
  ],
};

export const CHECK_STORIES: CheckStory[] = [lamplighter, almanac];
