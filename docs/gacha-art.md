# Card artwork and presentation standard

Every illustration needs the same care, from the smallest thumbnail to a
full-screen scene. Rarity changes the presentation requirements. See the
[activity rules](gacha.md) for acquisition and collection behavior.

For a new card, begin with [classification](#content-classification) and
[rarity](#rarity-requirements). Before accepting it, use the
[review checklist](#acceptance-for-additions) in the
[local preview](gacha.md#standalone-local-preview).

## Content classification

All five original Gacha Simulator characters (ChatGPT, Claude, DeepSeek, Gemini and GLM) are adult women aged 18 or older. Their ages are the same in the regular and chibi art styles.

`internal/artwork/catalog.json` is the shared Go and browser classification
registry. Every card, illustration, cover and appearance has an explicit
`general` or `r18` rating. Sweet Hide-and-Seek's two cards, theme illustration
and pool cover are `r18`, including all their derivatives. Asset ownership
rules cover the corresponding previews, full-size images, layers and variants.
Shared textures have one owner, and artwork that reuses them declares `uses`
dependencies so its effective rating includes those sources. Card `scene`
references additionally govern heartfelt-moment backgrounds.

Private Encore's three adult character cards, illustration, cover and all
derived scene and animation assets are also `r18`. Its registered eye openings
preserve surrounding facial artwork during blinking; separately pinned accessory
tips move over a restored backing. Stage light and confetti clear every frame
and leave a quiet interval between events. The theme remains SSR and grants no
dedicated site appearance.

New artwork must register its files or literal path prefixes and pass catalog
coverage validation. Keep default appearance and fallback cover general. The
administrator's R-18 switch controls both rendering and direct asset delivery;
candidate labels are separate from the artwork, so allowed detail views and
applied appearances remain unobstructed.

Sweet Hide-and-Seek has two animated SSR portraits with local lighting
effects on the lamps and glass. Its group illustration and pool cover stay
static. The theme grants no SP site appearance. The character-free backgrounds and
retained foregrounds share the theme's R-18 classification, including standard,
thumbnail and high-resolution WebP exports. Its adult artwork is included in
the public source distribution and remains disabled by default in the product.
Heartfelt moments retain each card's aligned static scenery behind the animated
character so the hand-to-door and foreground contact points remain supported.

### Year of the Sheep

Each of the [ten Lunar New Year SP themes](gacha.md#year-of-the-sheep) has a
single character, a card, a separately framed wide illustration and pool
cover, and a dedicated light and dark site appearance. The general and R-18
editions use distinct card and theme IDs. The adult editions contain nudity.
Rate each card, illustration, cover and appearance, including every thumbnail,
background, shadow, eye layer, accessory and high-resolution derivative.
A general edition must be usable with R-18 artwork disabled.

Under the gacha asset root, `motion/<card-id>/` holds the character, registered
closed eyes and any separate accessories. `moment/<card-id>/` holds the contact
shadow. `appearances/` supplies the light and dark scene backgrounds. Keep the
same registrations for larger exports under `hires/`. Use each finished
composition's dimensions when placing the layers. The card's output size does
not determine the original character canvas.

For these themes, choosing the card, illustration or cover in Heartfelt
moments brings the same scene to life, with both character and environmental
motion. Check the two color modes, pause and reduced motion in both Heartfelt
moments and the dedicated appearance. Verify that the collection keeps the
original still illustration and pool cover. The [asset notice](../web/public/assets/gacha/NOTICE.md#year-of-the-sheep)
lists the editions and delivery sizes.

## Artwork and identity

A Date in the Snow adds five general-rated limited SSR portraits. Its Christmas
drawing room keeps the snowy night beyond the windows and supports both standing
poses and Claude's reading chair. Registered character and closed-eye plates
keep the face and moving accessories aligned. The light sequence follows
individual bulbs along the garland. The group portrait and pool cover use
separate arrangements so the snow globe, presents and shoes stay in view. The theme does not grant a site appearance.

- Use the established character references. Preserve identifying hair, eyes, anatomy, accessories and signature motifs across outfits; create an original scene for each card.
- Keep a clean, textless, frameless 2:3 portrait master, at least 1024 × 1536 native pixels. Retain a higher-resolution original when its detail is reliable. Upscaling does not count as added source detail.
- Display names use “Theme · Character” (Chinese: “主题·角色”). Render names, rarity, counters and borders in the interface.
- Use the full-size girl designs for ordinary themes. Explicitly designated chibi themes may use the corresponding chibi references.
- All rarities require finished composition, expressive faces, sound anatomy, clean edges, coherent lighting and distinct outfits. Keep important features readable in thumbnails.
- Trace every visible limb from shoulder through elbow and wrist before approving its hand. Check handedness from the character's anatomy and the visible palm/back orientation, then count one thumb and four fingers. Verify foreshortening, joint direction and occluded digits at full size. Match palm width, finger thickness and finger spread to the character's build, while retaining plausible perspective enlargement. Apply the same review to cards, companion illustrations, both wallpaper variants and every animation pose. A hand correction must preserve correct limbs and propagate to animation layers and static fallbacks.
- Inspect enlarged crops of distant hands, fingertips and partially hidden limbs before reviewing the full composition. Trace each digit from its own root through its joints; five visible tips alone do not prove correct anatomy. After a correction, review the registered composite again before exporting derivatives. If a hand still reads as unnatural, revise its pose or use coherent clothing/foreground occlusion within the approved scope; a technical explanation of the anatomy cannot substitute for a convincing image.
- Retain references, source images, layered animation inputs, authoring parameters, licensing and adoption status in the maintained asset library. Ship optimized derivatives with applicable notices.

## Layered production

Create the character-free theme background first. Author transparent character foregrounds against that background, then compose the card, companion illustration and pool cover from the retained layers. Independent compositions may retain connected props in their foreground layer to preserve contact and occlusion. Keep registration, alpha, source references and composition parameters with the artwork; flattened output is a delivery derivative.

Inspect transparent corrections on light and dark neutral backgrounds and on the actual scene. Check corners, finger gaps, fine hair and translucent fabric for unwanted opacity, dark haze, patch seams and duplicated outlines. A transparent preview alone does not establish clean alpha. Keep accepted and rejected revisions distinct so a later export cannot restore an earlier defect.

Check extracted hair against the original silhouette before repairing its alpha. Hair layers must exclude hands, clothing, supports and tails, including any seam overlap. Private Encore uses separate rear locks, continuous shoulder/elbow/wrist weights and restrained thoracic breathing. Supported hands and planted feet stay anchored; hands touching the head follow its transform. Nearly straight supported arms use soft extension to avoid an inverse-kinematics snap.

The standalone gacha preview includes a copy-review page at `?view=copy`. It reads theme, card, dialogue, pool, appearance and interface copy from the current sources in both languages. Reviewers can filter and edit text, retain browser drafts, and export or import a JSON change package. Source changes and competing edits remain available for review; this page does not write production copy or call a server mutation.

Keep the objects that make an action coherent in the same registered foreground: a receiving cup beneath a pouring teapot, a supported saucer, a table beneath writing or sealing, a seat beneath a seated figure, and water contact beneath a fingertip. Verify these relationships in the complete scene, small previews and independent character views. Prop corrections must reach standard and high-resolution cards, thumbnails and foreground layers together.

Existing N/R/SR cards use separate theme backgrounds and character layers. Existing group illustrations and covers retain their original cast compositions as registered foreground layers. Existing SSR/SP character, eyelid and scene layers remain reusable. The asset composition manifest records the inputs and placement. Keep the former flattened masters in the local archive.

SSR card backgrounds stay static while their characters animate. SP also requires coordinated background animation and the complete dedicated site appearance. In Heartfelt moments, earlier cards keep a static background and only SSR/SP characters animate. The [Year of the Sheep](#year-of-the-sheep) scenes also animate the surroundings.

New SSR and SP motion should remain visible at the actual desktop and phone
display sizes. Combine anatomically constrained breathing with pose-appropriate
hair, cloth and environmental follow-through, with clear driving motion, delay
and settling. Preserve roots, support, hand-to-prop contact and occlusion.
Prepare missing layers, backing plates or bindings before accepting a finished
animation. Blinking plus barely visible tip movement is insufficient; whole-body
waves, unsupported bouncing and extra particles cannot replace character motion.

### Moment-only expanded frames

Keep adopted expanded derivatives under `moment/<card-id>/` and
`hires/moment/<card-id>/`, separate from existing cards, portrait crops and site
appearances. `composition.json` is the display-registration source:
`moment_layers.expansion` retains `canvas`, `originalRegion` and adopted hero/eye
paths; an aligned scene has its own `moment_layers.scene` registration. Use the
actual recorded offsets and dimensions, including additional top or transparent
padding. Keep the original character scale, bottom anchor, eye coordinates and
motion rig. On ordinary wide pages, move the canonical box inward by its actual
right margin and reserve both added sides beside the readable content; phone
and game layouts keep their existing placement.

For native SP inputs, first reveal the uncropped source through the camera.
A separately painted still beneath cropped animation cannot supply moving hair
or clothing. Keep static fallback and reduced-motion output registered with
the same complete frame. Sweet eye-state sampling adds only the registered
source offset; its face masks and original motion vertices remain canonical.
An expanded s-claude scene must use the character's scale and hand-to-door
contact transform, with the existing character-free theme as the surrounding
plate; independent background cover would break that registration.

Retain each source PNG, source/output SHA-256, canvas and original region,
workflow/model revision, available model-license evidence and adoption status
with the artwork record. Generated margins must preserve the complete original
RGBA rectangle; keep native renderer sampling limits separate from static
pixel-retention checks. State resampling dimensions explicitly. Authoring model
licenses are distinct from project code and artwork notices; do not substitute
an architecture source license for a model-weight license. The
[asset notice](../web/public/assets/gacha/NOTICE.md#moment-only-expanded-frames)
records the currently shipped derivatives and authoring sources.

## High-resolution delivery

Target 2560 × 3840 portrait derivatives and 3840 × 2160 landscape derivatives for desktop appreciation, including animation layers. Keep native masters and enhancement settings separately. Enhanced derivatives improve display clarity but must not be described as new native detail. Inspect faces, fine jewelry, patterned cloth, transparent edges and painted textures before adoption; reject oversharpening and invented features.

Use responsive image candidates for full illustrations and pool covers. Continue using small static thumbnails in lists. Size animation canvases to the displayed physical pixels, with a bounded resolution budget, so playback does not reduce a sharp still to a low-resolution canvas. Load the larger textures only when the display needs them. Review both static and animated artwork in a 3840 × 2160 viewport.

## Rarity requirements

| Rarity | Artwork                                                                                                                             | Draw presentation                                                                               |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| N / R  | Complete static illustration                                                                                                        | Brief automatic reveal with clearly readable rarity                                             |
| SR     | Complete static illustration                                                                                                        | Stronger reveal; wait for interaction                                                           |
| SSR    | Layered animated illustration, static fallback and pause                                                                            | Full-viewport spectacle and individual close-up; wait for interaction                           |
| SP     | Individually composed character scene, continuously animated background and coordinated character motion; static fallback and pause | More prominent spectacle than SSR, distinct rarity treatment and close-up; wait for interaction |

N and R continue automatically. SR and higher wait for a click on the presentation surface or Continue, while their artwork keeps moving. First-acquisition SSR/SP scenes keep Skip, close, Escape and Continue unavailable until their full dialogue is visible. After all required encounters finish, Skip reaches the final results. Owned SSR/SP cards offer both encounter replays, which remain freely closable. Ten-pulls end with all ten cards visible; duplicate cards additionally animate their conversion into shards. Music, sound effects, supported-device vibration and reduced motion remain controllable.

## Animation quality

Use continuous, restrained motion: breathing, natural blinking, slight head/shoulder movement and flowing hair or fabric. Motion must be noticeable promptly at actual phone display size. Increase existing motion amplitudes when needed; do not add unrelated gestures merely to signal rarity.

Give each SSR character a gesture that fits the scene. Time the gaze, turn and hand movement around that gesture. Let the painted environment respond locally, such as a lamp flickering or a firework fading. Keep the support surface, face shape and contact edges stable.

Check both extremes of each gesture. Keep fingers in contact with the object, attach hanging ornaments to the moving parent and move any reflected light with the glass. Check cut edges on the portrait and the expanded frame separately. A camera change or a resize while paused must repaint the same pose.

SP also animates the scene during both the draw close-up and catalogue appreciation. Choose movement from its imagery: celestial light and star drift, for example, or a gliding creature and moving cloud currents. Coordinate direction, phase and amplitude with the character. Preserve architectural lines, facial geometry and readable silhouettes; avoid whole-image wobble, edge gaps and abrupt resets. Background light should support the portrait.

Keep loops continuous in both position and velocity. Preserve a complete static composition when reduced motion is selected, rendering is unavailable or loading fails. Pause freezes the whole scene, and hidden pages suspend animation. Stop and release animation resources when the artwork closes. Lists use static thumbnails.

## Themes and companion illustrations

Most non-SP themes contain all five characters with a common rarity and art direction. Sweet Hide-and-Seek has two cards and Private Encore has three. Every SP theme contains one character card. Obtaining that card completes its theme. Published membership is immutable; additions belong to new themes.

Every theme has a separate 16:9 appreciation illustration. Multi-card themes use a coherent group scene based on their approved portraits. SP uses a dedicated scene for its single character. Do not substitute a row of portrait crops. Show a blurred preview and collection progress before completion; show the full clear illustration immediately on completion. Ticket, credit and donation-credit rewards are claimed separately.

Pool covers use independent compositions and safe desktop/mobile crops. They do not expose the complete locked appreciation illustration or bake configurable pool names into the image.

## SP site appearances

Each SP card includes one unlockable site appearance with coordinated light and dark variants, two finished animated background compositions, responsive cropping and modest UI styling. Preserve layout, text and form readability, keyboard focus and state contrast. Game scenes retain their own visual identity. Non-default appearances provide a top-bar appreciation control that hides the interface without discarding page state. Keep an accessible return control, support Escape, restore focus and respect reduced-motion preferences.

Build large wallpaper scenes from complete background plates and separately composited characters, open/closed eyes, clouds and moving objects. Reconstruct scenery hidden behind a moving object so it can travel across the viewport without dragging or revealing a hole. Celestial scenes use layered clouds, orbiting celestial bodies, drifting stars and water currents; wandering scenes also include a complete whale travelling across the screen with coordinated fin and tail movement.

Keep scene depth explicit: distant stars and meteors, opaque celestial bodies, atmospheric clouds, architecture and hanging ornaments, characters, then near plants where the composition calls for overlap. Painted clouds need the same foreground occlusion as moving cloud layers. Derive registered masks when a complete plate contains several depths; reuse its original colour detail so extraction does not add doubled edges. Inspect the full travel path behind arches, fine chains and translucent cloud edges.

Keep water highlights inside their owning scenery material and depth mask. Do not repaint opaque rectangles of the background after moving objects. Verify overlap while creatures cross every water region and while celestial bodies cross clouds and ornaments, including wide desktop and tall phone crops.

Use brief, infrequent meteors and low-intensity light travelling along actual star decorations. Confine a light breeze to nearby foliage tips, with stems and masonry anchored. Keep these accents quieter than the characters. Creature translation should feel unhurried on both desktop and phone, with a coherent, independent swimming stroke.

Keep the wallpaper portrait rigid except for explicitly authored free hair and trailing fabric. Use finite regions with zero weight outside, feathered edges and pinned roots; review the weight overlay on every illustration. Faces, hands, limbs and fitted clothes must stay fixed. Broad body fields and travelling sine waves create a rubbery silhouette even at low amplitude. Breathing or head turns require separate anatomical constraints before adoption.

Large-scene motion must follow the depicted object. Keep scenery, architecture and celestial silhouettes rigid. Move cloud layers independently; confine flowing highlights to authored water regions. Articulate a swimming creature through its tail stock, flukes and fins with a shared stroke and delayed follow-through. Wrap travelling objects only after their entire silhouette, including the motion envelope, has left the viewport.

Blinking needs continuous intermediate eyelid shapes, not an opacity dissolve between open and closed eyes. Fit separate lid and lash contours to each eye, including its angle and perspective. Restrict texture remapping to the lash ribbon; eyebrows, nose, cheeks, iris and catchlights stay at their painted coordinates as the lids cover the opening. Check fixed-time open, half-closed and closed frames: skin outside the authored eye opening must not move or change. Ease both ends of the blink to avoid a one-frame jump. Use an even rendering cadence with fractional time carried between refreshes; review normal playback and intermediate poses on different refresh rates. A high average frame rate alone does not demonstrate smooth motion.

Draw moons as complete opaque spheres with a coherent light direction and a soft day/night terminator. Ordinary phases describe the visible sunlit portion, not a transparent cutout or an eclipse. Background stars and farther bodies cannot show through the unlit hemisphere. Preserve the intended fantasy scale: oversized bodies and dramatic depth are welcome when silhouettes, lighting and occlusion remain coherent. Use slow, continuous paths. Separate painted glow from the solid surface: never map a baked halo onto the sphere as a thick shell. Let silver and gold light bloom softly from the illuminated edge into the sky, with no bright outline around the dark hemisphere. Keep luminous surface detail and the intended fantasy grandeur. Update the static fallback whenever the composition, lighting or occlusion changes.

Animate both light and dark wallpaper variants with coordinated free hair and fabric motion plus movement native to the scene. Add breathing only with the anatomical constraints described above. Keep faces, hands, architecture and the interface stable. Use a seamless loop, preserve the original responsive crop, and avoid whole-image wobble. Cap rendering work, suspend hidden tabs and release resources when switching appearance or leaving the account. System reduced motion and rendering failures show the complete static painting. Review a full loop at desktop and phone sizes in both color modes. This requirement applies to future SP appearances as well.

Keep the same component structure in light and dark appearances. Use softly tinted, blurred surfaces with diffuse edges and a more opaque reading area; inputs, statuses, dialogs and keyboard focus must remain distinct over every part of the moving scene. Review forms, tables and dialogs while the brightest and darkest background regions pass behind them.

Acquisition unlocks the appearance immediately, including shop redemption. Selection remains voluntary in Appearance and follows the existing light/dark/system preference. SP keeps the SSR draw tier and shards; rarity styling must not imply a separate initial probability tier.

## Acceptance for additions

Use the production components on desktop and phone in light and dark
modes. Check the same scene at rest, in motion and with reduced motion.

| View | What to inspect |
| --- | --- |
| Thumbnail, card, close-up and theme | Compare identity, proportions, crop, hands, fingers, accessories and visible edges between views. |
| Character in motion | Watch a complete loop and its seam at normal speed. Check a blink, a head turn, a moving hand and any point where a limb passes in front of clothing or the torso. |
| Frame-by-frame review | Pause at the largest displacement. Look for doubled outlines, missing backing layers, drifting facial features and unintended movement of nearby anatomy. |
| Background and foreground | Check the start, peak and end of each transient effect. Verify that particles clear, the background stays continuous and controls remain readable. |
| Reveal and collection | Read the rarity, check the SR-or-higher hold, skip, reunion, duplicate conversion and theme unlock. Check both languages on the narrowest view. |
| Site appearance | Apply the SP scene, scroll into a long page and return. Open the full scene. Pause it and check the static fallback. |

Watch the actual motion after edits. Asset checks and screenshots alone
cannot show whether a blink looks natural or a loop hesitates at its seam.

## Copy

Every card has its own bilingual character voice. Use an established personality and at most one gentle joke. Express affection plainly and make room for relaxed, intimate everyday moments. Keep warmth specific to the scene: sharing food, holding hands, a date or an invitation. Familiar character motifs may appear sparingly; do not turn every voice into a joke about AI or computing. Never belittle users or other models.

N/R lines are light and everyday; SR grows more personal; SSR and SP can express love directly. SP connects its imagery to a concrete wish to be close to the player, with an intimate second paragraph. Avoid repeated ellipses, em dashes, coy denials, slogan-like contrasts and generic promises. Vary sentence lengths, openings and punctuation across the entire catalogue. Match the scene's content rating and direct intimate lines toward the player. Each paragraph is at most 40 Chinese characters or 110 English characters and occupies no more than three lines in the phone close-up. Review both languages and the actual narrow-screen wrapping before adoption.

Keep voices in the presentation catalogue, separate from theme taglines. Show individual lines in SR focus, SSR/SP close-ups and owned-card appreciation; use theme taglines for theme memories. New SP encounters include a short prelude and a delayed second paragraph. Reunions use a distinct line without replaying the prelude. New voices require editorial approval before final adoption.

Ten-pulls share one card board and reveal in receipt order. SR focuses within the board; SSR/SP charge before their full-screen close-up. Optional card-back hints apply only to SR and higher. Turning hints off keeps the portal neutral and all unrevealed backs identical. Pausing or hiding the page retains scene time and freezes artwork; skipping shows the unchanged complete receipt without another draw once first encounters finish. Reduced motion presents the complete static first-encounter dialogue before the receipt.

### Eyelids and animation timing

SSR and SP card eyes have separate contours calibrated to their open and closed layers. Animate the lash ribbon while keeping the iris and surrounding face at fixed source coordinates; do not blend an oval face patch. Keep glasses, hair roots and nearby ornaments outside the moving eyelid. Validate the open, partial and closed poses for every new card, at normal playback speed as well as enlarged.

Cards and appearance wallpapers share the blink envelope and phase-preserving frame cadence. Use elapsed time, preserve fractional frame budgets, pause while hidden and avoid a jump on resume. Check the actual painted frame rate in a regular browser. A smooth timing curve does not compensate for a low refresh rate or misaligned artwork.

For layered scenery, establish the far-to-near order before adding motion. Apply water highlights inside their own scenery layers, preserve rigid architecture and celestial silhouettes, and inspect overlap at both extremes of the movement. Static fallback and high-resolution variants must use the same accepted composition.

## Additional SP content

Across the Mirror Sea uses mirror-edge light and reflected scenery; Amber Vow uses refined portrait and eyelid registration; Shared Daylight keeps its offered hand settled; A Notice to Steal Your Heart keeps its head and arms steady while breathing, hair and cloth continue. Each includes standard and enhanced stills, matching dedicated wallpapers and separate heartfelt-moment scenery/character derivatives. These scenes contain no encounter videos or additional background music. See the [asset notice](../web/public/assets/gacha/NOTICE.md) for specific clothing and content guidance.

Amber Vow uses separate hall, banner and chandelier plates, with anchored cloth motion, rigid suspended fixtures, moving window light, layered gold dust and foreground books. Its existing 14-bone character and 17.6-second motion remain. A localized footwear texture and separate sole shadows establish floor contact without replacing the face, hands or eye plates. The desktop appearance places the face in the right margin independently of the card composition; compact screens use a separate placement below navigation. Static scenery and character layers share that placement, including when motion is reduced or unavailable. Hall enhancement and transparent-layer resampling are identified separately in the asset notice.

Shared Daylight pairs warm dawn with deep-blue predawn light on the existing platform. A Notice to Steal Your Heart pairs moonlight with candlelight, with its balance and floor shadows anchored to the supporting foot while retaining the raised-foot pose. Across the Mirror Sea adds localized motion and reflected light within the existing mirrors and stone scenery. Each has separate responsive wallpaper layers and matching static fallbacks. Standard and enhanced output share registered character inputs; resampled backgrounds are identified in the asset notice. The moonlit-room background canvas scales with the display between the base and source resolutions.
