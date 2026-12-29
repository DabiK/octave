import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { LogoBerth, Passage } from "../../particles/Particles.tsx";
import { Highlighted } from "../../components/content/Code.tsx";
import { Close } from "../../components/content/icons.tsx";

/** L'exemple suivi : trois demandes à la suite dans la même session, puis une conversation résumée. */
const TURNS = [
  { ask: "Which files are the largest?", next: "Ask a second question",
    code: `from pathlib import Path
from subprocess import check_output

paths = check_output(["git", "ls-files", "-z", "*.ts"]).decode().split("\\0")
files = sorted(
    ((Path(p).stat().st_size, p) for p in paths if p and Path(p).is_file()),
    reverse=True,
)
print(files[:3])`,
    output: "[(121848, 'tests/widgets-reprise.test.ts'), (99719, 'src/session.ts'), (75379, 'tests/widgets.test.ts')]",
    past: "files = sorted(…)", note: <>350 files stay in <code>files</code>. The model reads three.</> },
  { ask: "What share of the total is that?", next: "Ask for a check",
    code: `top = sum(size for size, _ in files[:3])
total = sum(size for size, _ in files)
print(f"{top} / {total} = {top / total:.1%}")`,
    output: "296946 / 3354274 = 8.9%",
    past: "296946 / 3354274 = 8.9%", note: "No second scan. The list was still there." },
  { ask: "Write a check we can run again.", next: "Let the conversation fill up",
    code: `async def diagnose():
    run = await bash("npm test")
    if run.exit_code == 0:
        return []
    return await task.run(
        f"Find the cause of this failure.\\n{run.output[-2000:]}"
    )

print(await diagnose())`,
    output: "[]", past: "", note: "The agent wrote itself a function. It can call it again later." },
] as const;
const VARIABLES = [["files", "list, 350 items", 0], ["top", "int, 296946", 1], ["total", "int, 3354274", 1], ["diagnose", "async function", 2]] as const;

const KINDS = {
  Worker: { when: "Get an independent look, from someone who starts fresh.",
    conversation: "Its assignment and your request", mark: "job", variables: <>A fresh Python session</>, kept: false,
    code: `tests = await task.spawn("Read the tests. List what they miss.")
code = await task.spawn("Read the code they cover. List the risks.")
reports = await task.wait([tests, code])` },
  Fork: { when: "Follow a lead without explaining everything again.",
    conversation: "The conversation so far", mark: "full", variables: <>Its own copy of <code>files, diagnose</code></>, kept: true,
    code: `cache = await task.fork("Cache repeated parses.", workspace="isolated")
single = await task.fork("Parse in one pass.", workspace="isolated")
reports = await task.wait([cache, single])` },
} as const;
type Kind = keyof typeof KINDS;

const Example = ({ code, output }: { code: string; output?: string }) => (
  <div class="example"><pre class="code"><Highlighted lang="python" text={code} /></pre>{output !== undefined && <div class="example-output">{output}</div>}</div>
);

function Screen({ title, lead, onClose, footer, children }: { title: string; lead: string; onClose(): void; footer: ComponentChildren; children: ComponentChildren }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  return (
    <main class="introduction" aria-label="How Octave works">
      <LogoBerth role="back" id="introduction" />
      <Passage id={title} />
      <header class="introduction-head">
        <div class="introduction-top"><span class="brand-small">Octave</span>
          <button class="icon-btn" aria-label="Close introduction" title="Close introduction" onClick={onClose}><Close /></button></div>
        <h1 ref={heading} tabIndex={-1}>{title}</h1>
        <p>{lead}</p>
      </header>
      <div class="introduction-body">{children}</div>
      <footer class="introduction-foot">{footer}</footer>
    </main>
  );
}

/** Premier écran : la conversation passe, la session Python reste. */
function PythonSession({ onAgents, onClose }: { onAgents(): void; onClose(): void }) {
  const [step, setStep] = useState(0);
  const turn = TURNS[step], last = step === TURNS.length;
  return (
    <Screen title="One tool. It stays open." onClose={onClose}
      lead="The agent does everything by writing Python. The conversation is what the model remembers. The session is what it has."
      footer={<>
        <div class="introduction-actions">
          {step > 0 && <button class="btn" onClick={() => setStep(step - 1)}>Back</button>}
          <span class="sub">{step + 1} of {TURNS.length + 1}</span>
        </div>
        <div class="introduction-actions">
          {turn ? <><button class="btn" onClick={onAgents}>Skip to agents</button><button class="btn primary" onClick={() => setStep(step + 1)}>{turn.next}</button></>
            : <button class="btn primary" onClick={onAgents}>Next: the agents it starts</button>}
        </div>
      </>}>
      <section aria-labelledby="intro-conversation">
        <h2 id="intro-conversation">The conversation</h2>
        <div class="talk">
          {last && <div class="talk-summary"><b>Summary of the conversation</b><p class="sub">Three questions, three cells and their output now fit in one short text. The model starts from here.</p></div>}
          {!last && TURNS.slice(0, step).map((item, index) => (
            <div key={item.ask} class="talk-past"><p class="talk-ask">{item.ask}</p><p class="talk-cell"><b>Cell {index + 1}</b><code>{item.past}</code></p></div>
          ))}
          {turn && <><p class="talk-ask now">{turn.ask}</p><Example code={turn.code} output={turn.output} /></>}
        </div>
      </section>
      <section class="introduction-side" aria-labelledby="intro-session">
        <h2 id="intro-session">The Python session</h2>
        <dl class="kept">
          {VARIABLES.filter(([, , from]) => from <= step).map(([name, kind, from]) => <div key={name} class={from === step ? "new" : ""}><dt>{name}</dt><dd>{kind}</dd></div>)}
        </dl>
        <p class="introduction-note" role="status">{turn ? turn.note : <>The conversation shrank. <code>files</code> and <code>diagnose</code> did not move.</>}</p>
      </section>
    </Screen>
  );
}

/** Second écran : lancer un agent est une ligne de Python, et qui décide de quoi. */
function Agents({ connected, onSession, onClose, onSetUp }: { connected: boolean; onSession(): void; onClose(): void; onSetUp(): void }) {
  const [kind, setKind] = useState<Kind>("Worker");
  const shown = KINDS[kind];
  return (
    <Screen title="It writes its own team." onClose={onClose}
      lead="Starting another agent is a line of Python. So is waiting for it, reading its report, or asking for a second try."
      footer={<>
        <button class="btn" onClick={onSession}>Back</button>
        {connected ? <button class="btn primary" onClick={onClose}>Done</button> : <button class="btn primary" onClick={onSetUp}>Set up Octave</button>}
      </>}>
      <section aria-label="Two ways to start an agent">
        <div class="kinds">
          <div class="segmented" role="group" aria-label="Kind of agent">
            {(Object.keys(KINDS) as Kind[]).map(id => <button key={id} aria-pressed={kind === id} class={kind === id ? "on" : ""} onClick={() => setKind(id)}>{id}</button>)}
          </div>
          <p role="status">{shown.when}</p>
        </div>
        <div class="team">
          <div class="team-agent" role="group" aria-label="Main agent"><h3>Main agent</h3><ul>
            <li><span class="team-mark full" aria-hidden="true" />Your conversation</li><li><span class="team-mark vars" aria-hidden="true" /><code>files, diagnose</code></li></ul></div>
          <svg class="team-links" aria-hidden="true" viewBox="0 0 84 180" preserveAspectRatio="none"><path d="M6 90H40V45H76" /><path d="M40 90V135H76" /></svg>
          <div class="team-children">
            {[1, 2].map(number => (
              <div key={`${kind}${number}`} class="team-agent" role="group" aria-label={`${kind} ${number}`}><h3>{kind} {number}</h3><ul>
                <li><span class={`team-mark ${shown.mark}`} aria-hidden="true" /><span>{shown.conversation}</span></li>
                <li><span class={`team-mark ${shown.kept ? "vars" : ""}`} aria-hidden="true" /><span>{shown.variables}</span></li></ul></div>
            ))}
          </div>
        </div>
        <Example code={shown.code} />
        <div class="pair">
          <div><h3>What comes back</h3><p class="sub">A report with findings, checks and open questions. The agent reads it before it answers you.</p></div>
          <div><h3>What you see</h3><p class="sub">Every agent in the Agents panel, with its own thread, cells and variables.</p></div>
        </div>
      </section>
      <section class="introduction-side" aria-labelledby="intro-decides">
        <h2 id="intro-decides">Who decides what</h2>
        <ul class="facts">
          <li><h3>You</h3><p>The request, the folder and the default model. Write while it works to change direction, or press Stop to end the turn.</p></li>
          <li><h3>The agent</h3><p>How to split the work, whom to start, what to check and when to try again. It writes that in Python, and you can read every cell.</p></li>
          <li><h3>Octave</h3><p>The session, the agents, their messages and the limits. By default, eight agents started per request, two levels deep.</p></li>
        </ul>
        <p class="sub">Agents and their work count toward your quota.</p>
      </section>
    </Screen>
  );
}

export function Introduction({ agents, connected, onAgents, onSession, onClose, onSetUp }: {
  /** Second écran. */ agents: boolean; connected: boolean; onAgents(): void; onSession(): void; onClose(): void; onSetUp(): void;
}) {
  return agents ? <Agents connected={connected} onSession={onSession} onClose={onClose} onSetUp={onSetUp} /> : <PythonSession onAgents={onAgents} onClose={onClose} />;
}
