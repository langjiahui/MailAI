/* Original scenery for the mail companion. The sky, ridges and river share
 * one horizon. Trees use fixed positions so resizing never reseeds a scene. */
(() => {
  const intro = document.querySelector('.first-intro');
  const scene = document.createElement('div');
  scene.className = 'first-valley';
  scene.setAttribute('aria-hidden','true');
  const trees = positions => positions.map(([x,y,size]) =>
    `<use href="#valley-pine" transform="translate(${x} ${y}) scale(${size})"/>`).join('');
  const lights = [[16,217],[44,245],[64,195],[317,225],[355,145],[339,271],[370,262],[82,265],
    [285,238],[28,171],[122,104],[48,294],[309,166],[237,95],[316,308],[101,300],[200,299],[156,319]];
  const stars = [[67,91],[147,59],[262,25],[213,103],[379,73],[37,149],[115,22],[26,64],[279,133],
    [229,45],[363,116],[174,92],[351,32],[102,122],[175,19],[132,127],[236,127],[291,57],[381,19]];
  const dots = (positions, night = '') => positions.map(([x,y],i) =>
    `<circle class="valley-light ${night}" cx="${x}" cy="${y}" r="${[1.3,.8,1.75,1,.9][i%5]}" style="--delay:-${i*.7}s"/>`).join('');
  scene.innerHTML = `<svg class="valley-panorama" viewBox="0 0 400 380" preserveAspectRatio="none" fill="none">
    <defs>
      <linearGradient id="valley-dawn" x2="0" y2="1">
        <stop stop-color="var(--sky-high)"/><stop offset=".48" stop-color="var(--sky-low)"/>
        <stop offset=".7" stop-color="var(--haze)"/>
      </linearGradient>
      <radialGradient id="valley-sun">
        <stop stop-color="var(--sunlight)" stop-opacity=".98"/><stop offset=".38" stop-color="var(--sunlight)" stop-opacity=".62"/>
        <stop offset="1" stop-color="var(--sunlight)" stop-opacity="0"/>
      </radialGradient>
      <linearGradient id="valley-peak" x2="0" y2="1">
        <stop stop-color="var(--ridge)"/><stop offset="1" stop-color="var(--haze)"/>
      </linearGradient>
      <linearGradient id="valley-water" x2=".18" y2="1">
        <stop stop-color="var(--reflection)"/><stop offset=".42" stop-color="var(--river)"/>
        <stop offset="1" stop-color="var(--glen)"/>
      </linearGradient>
      <linearGradient id="valley-hill" x1="0" y1=".2" x2=".37" y2="1">
        <stop stop-color="var(--hill)"/><stop offset="1" stop-color="var(--haze)"/>
      </linearGradient>
      <linearGradient id="valley-woods" x2="0" y2="1">
        <stop stop-color="var(--wood)"/><stop offset="1" stop-color="var(--glen)"/>
      </linearGradient>
      <linearGradient id="valley-cloud" x2="0" y2="1">
        <stop stop-color="var(--cloud)"/><stop offset="1" stop-color="var(--cloud)" stop-opacity=".1"/>
      </linearGradient>
      <g id="valley-pine" fill="currentColor">
        <path d="M0-66Q-3-49-8-42l4-1q-3 10-8 15l6-1q-2 7-10 15l9-2Q-12-5-19-2Q-2 2 18-3q-7-6-10-14l7 2q-6-6-10-15l6 2q-5-6-7-15l4 1Q3-48 0-66"/>
        <path d="M0-45 1.4 8h-3Z"/>
      </g>
      <g id="valley-house">
        <path fill="var(--wall)" d="M0 0h21v-13L10-23 0-14Z"/>
        <path fill="var(--eave)" d="M21 0h20v-14H21Z"/>
        <path fill="var(--roof)" d="m-4-13 14-12h22l13 12H20L10-22 0-13Z"/>
        <path fill="var(--window)" d="M6-12h6v5H6zm20 1h3v5h-3zm7 0h3v5h-3z"/>
      </g>
    </defs>
    <path fill="url(#valley-dawn)" d="M0 0h400v380H0Z"/>
    <ellipse fill="url(#valley-sun)" cx="308" cy="122" rx="170" ry="167"/>
    <g class="valley-night">${dots(stars)}</g>
    <g class="valley-day">
      <circle cx="302" cy="112" r="35" fill="#fffbe5"/>
      <path d="M230 132q32-3 63-2t60-1q-65 7-123 3M255 125l54-1 45 2-70 1Z" fill="#fff5da" opacity=".7"/>
    </g>
    <path class="valley-night" d="M315 78a32 32 0 1 0 25 44 29 29 0 0 1-25-44Z" fill="#fff4cc"/>
    <g class="valley-clouds" fill="url(#valley-cloud)">
      <path d="M-40 121c41-14 54-5 69-12 18-7 11-16 44-11 33 6 15 19 74 20 25 1 41 8 53 11H-40Z"/>
      <path opacity=".85" d="M182 161c59-9 32-18 71-13 15 3 24-16 51-10 26 3 16-14 46-10s27-23 93-20v57Z"/>
      <path d="M-20 169c37-27 57 6 89-12 27-15 53 11 87 13v15H-20Z"/>
    </g>
    <path fill="url(#valley-peak)" d="M0 188 48 161l15 5q31-24 44-19l61 28 46-12 54 14q51-21 59-16l21 4 23-13 32-12v139H0Z"/>
    <path fill="url(#valley-peak)" d="M0 165q21 1 41 15c16 9 22 4 33 10q51 26 116 23l87-26q16 2 43-12l84-21v119H0Z"/>
    <path fill="url(#valley-hill)" d="M0 166c33 4 44 26 78 34s92 61 189 57H0Z"/>
    <path fill="url(#valley-hill)" d="M400 181c-43 6-56 21-79 29s-49 42-165 46h244Z"/>
    <path fill="url(#valley-water)" d="M0 246h400v134H0Z"/>
    <path d="M0 214q63 7 88 26t92 18q-58 3-180 1m400-53c-48-7-75 39-181 44q47 1 181-1" fill="var(--ridge)"/>
    <path fill="var(--reflection)" opacity=".75" d="m285 256 36-1-12 2h-29Zm-37 11 35-1 11 1-39 1Zm-47 16 61-1-6 1-46 1Zm-52 9 31-1 18 1-29 1Zm49 12 22-1 13 1-27 1Zm-35 9 35-1 28 1-42 1Zm67-22h31l-19 1Zm-86-20h43l-16 1Z"/>
    <g style="color:var(--hill)">
      ${trees([[0,243,.79],[14,244,.66],[27,249,.84],[43,251,.58],[51,255,.5],[62,259,.54],[77,263,.36],[95,266,.5],[112,268,.32],[138,271,.22],
        [288,267,.29],[304,266,.35],[321,259,.25],[332,257,.49],[339,255,.39],[348,254,.55],[364,251,.43],[371,252,.62],[394,252,.93]])}
      <path fill="currentColor" d="M0 236c79 6 66 31 176 35l-176 3Zm400-2q-68 8-107 27l-50 7 157-2Z"/>
    </g>
    <g class="valley-village">
      <use href="#valley-house" transform="translate(81 282) scale(.56)"/>
      <use href="#valley-house" transform="translate(51 280) scale(.82)"/>
      <use href="#valley-house" transform="translate(310 267) scale(.47)"/>
    </g>
    <g style="color:var(--wood)">
      ${trees([[0,277,1.37],[21,282,1.14],[39,277,.78],[108,282,.5],[125,286,.35],[308,274,.44],[343,273,.66],[366,266,1.2],[385,264,1.03],[399,272,1.62]])}
      <path fill="currentColor" d="M0 261c51 14 114 21 159 25q-24 5-159 7Zm400-13c-58 5-69 23-142 27l142 8Z"/>
    </g>
    <path fill="url(#valley-woods)" d="M0 272c76 9 58 42 194 51 68 5 137-39 206-52v111H0Z"/>
    <g style="color:var(--glen)">
      ${trees([[-3,326,1.66],[18,325,1.18],[38,320,1.06],[57,327,.84],[76,331,.62],[96,340,.66],[117,339,.33],[127,350,.46],
        [255,351,.36],[276,341,.52],[288,335,.5],[301,331,.71],[321,332,1.06],[337,325,.73],[351,319,1.18],[369,317,.94],[388,323,1.53],[403,312,1.7]])}
      <path fill="currentColor" d="M0 306c116 15 147 76 278 31l122-35v79H0Z"/>
    </g>
    <g class="valley-fireflies">${dots(lights)}</g>
    <g class="valley-route">
      <path d="M-9 184C42 163 112 83 68 81C25 80 53 158 152 111" stroke="var(--route)" stroke-width="1.6" stroke-dasharray="3 5" stroke-linecap="round"/>
      <g class="valley-plane">
        <path fill="#367a76" d="m112 103 55-9-35 24-5 14-2-20Z"/>
        <path fill="#fffcf0" d="m112 103 55-9-42 18Zm18 13 37-22-20 31Z"/>
        <path fill="#ebad66" d="m127 132 3-16 7 4Z"/>
        <path fill="#b5d6cb" d="m125 112 42-18-37 22-3 16Z"/>
      </g>
    </g>
  </svg>`;
  intro.prepend(scene);
})();
