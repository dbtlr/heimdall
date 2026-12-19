import { useId } from 'react';
import type { CSSProperties, ReactNode } from 'react';

// The bridge keeper at the fjord, drawn for the full-page states: lighting
// the way to a first System, looking through a spyglass at saved history,
// listening for a first Report, lost with a map, and mending the bridge.
//
// The drawing is artwork, not interface: the keeper and the bridge keep the
// colors written here in both themes, and the sky, water and land take the
// `--keeper-*` tokens the stylesheet sets for Dusk and Daylight.
export type KeeperPose = 'light' | 'listen' | 'look' | 'lost' | 'repair';

const INK = '#191e34';
const CREAM = '#fff6dd';

const token = (name: string): string => `var(--keeper-${name})`;
const fill = (name: string): CSSProperties => ({ fill: token(name) });
const stop = (name: string): CSSProperties => ({ stopColor: token(name) });

function Pier() {
  return (
    <g>
      <path d="M19 59H44V78Q54 67 70 65V88Q43 96 43 131H19Z" fill="currentColor" />
      <path d="M19 52V35L44 19V52Z" />
    </g>
  );
}

// The Heimdall bridge and star from the header, standing in the water.
function Bridge() {
  return (
    <g color="#102937" fill="#67decb" transform="translate(204 80) scale(.66)">
      <Pier />
      <g transform="translate(160) scale(-1 1)">
        <Pier />
      </g>
      <path d="M49 131Q51 94 80 94Q109 94 111 131H94Q94 111 80 111Q66 111 66 131Z" />
      <path d="M63 46L74 44L80 13L86 44L97 46L86 50L80 74L74 50Z" fill="#ff7658" />
      <path d="M80 32L83 44L91 46L83 49L80 60L77 49L69 46L77 44Z" fill="#ffe9ac" />
    </g>
  );
}

function Pine({ at }: { at: string }) {
  return (
    <path
      d="M0-80L-12-48-6-50-19-27-9-30-24-5-4-9-4 0H4V-9L24-5 9-30 19-27 6-50 12-48Z"
      style={fill('pine')}
      transform={at}
    />
  );
}

// The sky, the stars or sun, three ridges, the water with the bridge, and the
// shore with its pines.
function Fjord({ url }: { url: (name: string) => string }) {
  return (
    <g>
      <path d="M0 0H380V180H0z" fill={url('sky')} />
      <g style={{ opacity: token('night') }}>
        <path
          d="M-10 0H172Q86 88-30 58Q68 66 80 0M170 0H344C262 13 278 63 169 54Q234 39 228 0"
          fill={url('aurora')}
        />
        <path
          d="M45 48l2 8 6 2-6 2-2 8-2-8-6-2 6-2zM221 18l1 5 5 1-5 1-1 5-1-5-5-1 5-1zM269 65l1 4 4 1-4 1-1 4-1-4-4-1 4-1z"
          fill={CREAM}
        />
        <path
          d="M17 28h.1M52 15h.1M69 43h.1M85 74h.1M33 80h.1M180 15h.1M209 65h.1M241 49h.1M258 22h.1M288 35h.1M279 87h.1M298 56h.1"
          fill="none"
          opacity=".75"
          stroke={CREAM}
          strokeWidth="2.5"
        />
      </g>
      <g style={{ opacity: token('day') }}>
        <circle cx="287" cy="67" fill="#ffefbd" r="25" />
        <path
          d="M213 51h45m-20 7h47m10 16h39M19 29h42M0 36h47"
          fill="none"
          stroke="#fff9e3"
          strokeWidth="4"
        />
      </g>
      <path
        d="M0 112L50 85 98 120 145 100 181 125 253 83 280 102 318 63 380 113V185H0Z"
        style={fill('far')}
      />
      <path
        d="M21 101L50 85 63 95 52 91 43 99 43 94ZM210 108L253 83 280 102 254 91 246 101 244 95Z"
        fill="#ffb47c"
      />
      <path
        d="M0 101L50 114 76 110 127 145 222 124 276 105 325 121 380 90V180H0Z"
        style={fill('ridge')}
      />
      <path d="M0 121L48 147 150 155 211 134 271 147 335 118 380 141V187H0Z" style={fill('hill')} />
      <path d="M0 166H380V230H0z" fill={url('water')} />
      <Bridge />
      <path d="M246 169h22m-18 6h11m-9 6h16m-10 6h5" fill="none" stroke="#ffbd75" strokeWidth="3" />
      <path
        d="M153 172h45m17 5h13m-38 10h41m28-10h32m-40 20h21"
        fill="none"
        stroke="#8aede0"
        strokeWidth="2"
      />
      <Pine at="translate(15 183) scale(1.15)" />
      <Pine at="translate(41 182) scale(.7)" />
      <Pine at="translate(59 194) scale(.49)" />
      <path d="M0 165L42 184 114 192 192 183 209 196 259 207 350 230H0Z" style={fill('pine')} />
      <path d="M51 188L181 182 205 193 166 191 119 199 62 194Z" style={fill('rock')} />
    </g>
  );
}

// The keeper standing on the shore, in the plumed helm, cloak and tunic every
// pose starts from.
function Keeper() {
  return (
    <g stroke={INK} strokeWidth="3.2">
      <path d="M97 109Q81 114 73 135T45 172Q75 178 106 168L128 122Z" fill="#e75943" />
      <path d="M92 130L65 171 101 165Z" fill="#a5393a" stroke="none" />
      <path
        d="M95 162L92 188H117V164ZM135 164L138 188H164Q169 179 154 178L151 160Z"
        fill="#533245"
      />
      <path d="M101 107Q87 117 84 168L122 174 161 166 153 114Z" fill="#127883" />
      <path d="M87 148L154 144 157 155 86 160Z" fill="#ffbe5f" />
      <path
        d="M86 77Q77 122 112 136L110 129 132 145 149 131 148 138Q176 117 164 77Z"
        fill={CREAM}
      />
      <path
        d="M92 97L105 104Q107 122 129 135L115 121 144 136 133 142 109 125 111 133Q93 118 92 97Z"
        fill="#c8e2de"
        stroke="none"
      />
      <path d="M95 81Q92 113 125 112L146 112Q167 106 161 80Z" fill="#ffbf88" />
      <path
        d="M132 108Q120 102 107 116Q118 122 134 115Q144 121 157 114Q148 104 132 108Z"
        fill={CREAM}
      />
      <ellipse cx="134" cy="106" fill="#ff8968" rx="8" ry="5" strokeWidth="2" />
      <path d="M104 103h6m43-2h5" stroke="#d16957" strokeWidth="3" />
      <path d="M81 85Q80 43 123 41Q164 42 170 84Z" fill="#146c78" />
      <path d="M95 81Q96 54 122 44Q150 43 163 80Z" fill="#2ba6a1" stroke="none" />
      <path
        d="M92 72Q76 63 68 47Q59 57 73 73L66 70Q67 86 91 85ZM158 71Q176 63 182 44Q191 60 178 73L185 70Q184 84 162 86Z"
        fill="#fff1cd"
      />
      <path d="M77 79Q127 68 172 78L171 89Q129 81 78 91Z" fill="#ffbf59" />
      <path
        d="M129 32L134 55L148 59L134 63L129 82L124 63L111 59L124 55Z"
        fill="#f96b50"
        strokeWidth="2.3"
      />
      <path
        d="M129 46L131 57L138 59L131 61L129 70L127 61L120 59L127 57Z"
        fill="#fff2b8"
        stroke="none"
      />
      <path d="M93 69L99 61M104 56L106 55" fill="none" stroke={CREAM} />
    </g>
  );
}

// First setup: the keeper holds up a lantern.
function Light({ url }: { url: (name: string) => string }) {
  return (
    <>
      <circle cx="196" cy="138" fill={url('glow')} r="66" stroke="none" />
      <Keeper />
      <path d="M119 94v4m32-5v4" strokeWidth="5" />
      <path d="M93 132Q67 141 65 111L80 105 99 118" fill="#208e91" />
      <path d="M63 119l-5-8q-7-18 4-18l6 9q0-14 7-11l4 11q7-7 9 2l-9 13Z" fill="#ffbd58" />
      <path d="M48 112l-9-4m12-8-8-9" fill="none" stroke="#fff2ab" />
      <path d="M151 113Q165 103 176 101L186 115 167 137 151 133" fill="#229c9c" />
      <path d="M184 124q-4-25 10-25t10 25" fill="none" />
      <path d="M173 101l10-6q12-5 13 4l-2 10q-3 9-16 6Z" fill="#ffbf56" />
      <path d="M179 124h30l-2 30h-26Z" fill="#ffdd69" />
      <path d="m176 124 12-10h12l12 10ZM178 158l3-6h26l3 6Z" fill="#23495e" />
      <path d="m194 126 3 9 6 2-6 2-3 10-3-10-6-2 6-2Z" fill="#fffceb" stroke="none" />
      <path d="M218 140h8m-9 8 5 3m-5-19 6-4" fill="none" stroke="#fff8bc" />
    </>
  );
}

// Saved history: the keeper looks out through a spyglass.
function Look() {
  return (
    <>
      <Keeper />
      <path d="M111 98q5-6 11-1" fill="none" />
      <g transform="rotate(-12 150 95)">
        <path d="M142 90h74v10h-74Z" fill="#ef9953" />
        <path d="M160 86h56v17h-56Z" fill="#ffd374" />
        <path d="M183 83h42v24h-42Z" fill="#328d98" />
        <path d="M184 88h36" stroke="#81e1d1" />
        <path d="M142 87h8v16h-8ZM216 80h12v30h-12Z" fill="#ffc250" />
        <ellipse cx="229" cy="95" fill="#55c4d4" rx="7" ry="15" />
        <path d="M229 86v6" stroke="#fff6da" />
        <path d="M166 102q-2 23-31 33l-7-12 28-24M204 107q-7 26-43 37l-6-18 32-22" fill="#269398" />
        <path
          d="M149 104q-3-19 8-16 13 5 9 18-9 12-17-2ZM185 109q-2-15 9-16 11 1 10 16-8 15-19 0Z"
          fill="#ffbc56"
        />
      </g>
      <path
        d="M262 27q8-2 11 6 5-8 11-7m8 14q5-2 8 3 4-6 9-4"
        fill="none"
        stroke={token('sky-ink')}
        strokeWidth="2"
      />
    </>
  );
}

// Waiting for a first Report: the keeper sounds the horn and listens.
function Listen() {
  return (
    <>
      <Keeper />
      <path d="M119 93v4m32-5v4" strokeWidth="5" />
      <path d="M94 109Q132 157 189 103L212 148Q129 188 87 117Z" fill="#ffbe53" />
      <path d="M102 131Q147 166 200 131L208 147Q147 176 102 131" fill="#bd4e35" stroke="none" />
      <path d="M132 141Q160 143 183 126" fill="none" stroke={CREAM} />
      <ellipse cx="199" cy="123" fill="#ffbd46" rx="16" ry="31" transform="rotate(-28 199 123)" />
      <ellipse cx="199" cy="123" fill="#155967" rx="9" ry="23" transform="rotate(-28 199 123)" />
      <path
        d="M104 141Q115 140 114 157Q103 167 95 152Z M159 146Q169 139 172 156Q166 169 154 159Z"
        fill="#ffbd56"
      />
      <path d="M230 93q-7 2-8 10m4-19q-10 2-13 16" fill="none" stroke={token('sky-ink')} />
    </>
  );
}

// Page not found: the keeper puzzles over a map with a question overhead.
function Lost() {
  return (
    <>
      <Keeper />
      <path d="M118 95v4m30-5v4" strokeWidth="5" />
      <path d="M110 93l10-4m24 0 10 2" fill="none" stroke={CREAM} strokeWidth="3" />
      <path d="M106 119L136 127 160 118 187 126 178 170 155 163 131 171 101 163Z" fill="#fff1c7" />
      <path d="M136 128L131 169M160 120L155 162" stroke="#dba76d" strokeWidth="2" />
      <path
        d="M111 153Q113 133 134 143T168 139"
        fill="none"
        stroke="#247682"
        strokeDasharray="3 5"
        strokeWidth="2.5"
      />
      <path d="M164 132l9 8m0-8-9 8" stroke="#d94129" />
      <path
        d="M93 145Q94 132 105 134L111 142Q115 159 99 156Z M185 137Q175 133 175 151Q183 159 191 146Z"
        fill="#ffbd56"
      />
      <path
        d="M181 28Q182 18 193 22Q203 28 192 35L190 39M188 47h.1"
        fill="none"
        stroke={token('sky-ink')}
        strokeWidth="4"
      />
    </>
  );
}

// A page that could not load: the keeper mends the bridge's rope with two
// mallets.
function Repair() {
  const rope = 'M65 112Q45 122 41 165T77 195Q94 188 86 170M183 108Q216 113 205 159T159 188L149 156';
  return (
    <>
      <Keeper />
      <path d="M119 98v3m28-4v3" strokeWidth="5" />
      <path d="M110 95l11-6m22 1 11 4" fill="none" stroke={CREAM} />
      <path d={rope} fill="none" strokeWidth="8" />
      <path d={rope} fill="none" stroke="#68e5d8" strokeWidth="3" />
      <path d="M48 106L68 88 83 105 63 121ZM161 107L183 87 198 106 181 122Z" fill="#ffb33c" />
      <path d="M52 96l-6-7m14 1-6-7" stroke="#fff4c7" strokeWidth="5" />
      <path d="M179 96l-4 4m12 4-4 4" strokeWidth="4" />
      <path
        d="M59 123Q45 114 56 105Q62 99 74 110Q79 125 59 123ZM180 111Q197 100 201 118Q194 133 182 127Z"
        fill="#ffc367"
      />
      <path
        d="M28 106l9-2m-2-16-7-4m13-9-2-9m162 29 9-4m-16-9 5-11"
        stroke={token('sky-ink')}
        strokeWidth="4"
      />
    </>
  );
}

const POSES: Record<KeeperPose, (url: (name: string) => string) => ReactNode> = {
  light: (url) => <Light url={url} />,
  listen: () => <Listen />,
  look: () => <Look />,
  lost: () => <Lost />,
  repair: () => <Repair />,
};

// The scene, decorative only: the words beside it carry the meaning. Each
// drawing names its own gradients, because a page can hold two, one in a
// layout CSS hides, and a hidden one cannot lend its gradients to the other.
export function KeeperArt({ className, pose }: { className?: string; pose: KeeperPose }) {
  const prefix = `keeper${useId().replaceAll(/[^\da-z]/giu, '')}`;
  const url = (name: string) => `url(#${prefix}-${name})`;
  return (
    <svg
      aria-hidden="true"
      className={className}
      focusable="false"
      preserveAspectRatio="xMinYMid slice"
      strokeLinecap="round"
      strokeLinejoin="round"
      viewBox="0 0 380 230"
    >
      <defs>
        <linearGradient id={`${prefix}-sky`} x2="0" y2="1">
          <stop style={stop('sky-1')} />
          <stop offset=".55" style={stop('sky-2')} />
          <stop offset=".83" style={stop('sky-3')} />
          <stop offset="1" style={stop('sky-4')} />
        </linearGradient>
        <linearGradient id={`${prefix}-water`} x2="0" y2="1">
          <stop style={stop('water-1')} />
          <stop offset="1" style={stop('water-2')} />
        </linearGradient>
        <linearGradient id={`${prefix}-aurora`} x2="0" y2="1">
          <stop stopColor="#62ffe2" stopOpacity="0" />
          <stop offset="1" stopColor="#62ffe2" stopOpacity=".62" />
        </linearGradient>
        <radialGradient id={`${prefix}-glow`}>
          <stop stopColor="#fff6b5" />
          <stop offset="1" stopColor="#ffb145" stopOpacity="0" />
        </radialGradient>
      </defs>
      <Fjord url={url} />
      <g
        className="translate-x-[28px] translate-y-[31px] scale-[.79] @min-[34rem]:translate-none @min-[34rem]:scale-100"
        stroke={INK}
        strokeWidth="3"
      >
        {POSES[pose](url)}
      </g>
    </svg>
  );
}
