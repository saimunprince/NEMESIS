import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { GLYPH_SHADER_PATCH, patchGlyphShader } from './orbScene';

// The orb's glyphs are drawn as instances of one quad (orbScene.ts, glyphMaterial). The quad is
// turned to the camera by a change to three's own basic vertex shader: these tests fail if a three
// upgrade moves the parts that change replaces.
describe('orb glyph shader', () => {
  it("fits the three.js in use: every part it replaces is in the basic material's vertex shader", () => {
    const src = THREE.ShaderLib.basic.vertexShader;
    for (const [from] of GLYPH_SHADER_PATCH) expect(src).toContain(from);
    const out = patchGlyphShader(src);
    expect(out).not.toBeNull();
    expect(out).toContain('attribute float aGlyph;');
    // Placed as three's sprite shader places a sprite: the centre in view space, the corner added there.
    expect(out).toContain('vec4 mvPosition = modelViewMatrix * instanceMatrix[ 3 ];');
    expect(out).not.toContain('#include <project_vertex>');
    // One row of the texture per string (16 strings).
    expect(out).toContain('/ 16.0');
    // Each part replaced once, in order: the attribute is declared before main() uses it.
    expect(out!.indexOf('attribute float aGlyph;')).toBeLessThan(out!.indexOf('void main()'));
  });

  it('gives null, not a half-changed shader, when a part is missing', () => {
    expect(patchGlyphShader('#include <common>\nvoid main() {\n#include <uv_vertex>\n}')).toBeNull();
  });
});
