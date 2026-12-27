#include "../web/platform/src/web_draw_state_cache.h"

#include <cassert>
#include <cstdint>

struct MockGL {
	openlr2_web::DrawStateCache state;
	uint64_t programCalls = 0;
	uint64_t activeTextureCalls = 0;
	uint32_t boundProgram = 0;
	uint32_t activeTexture = 0;

	void draw(uint32_t program, uint32_t textureUnit) {
		if (state.needsProgram(program)) {
			++programCalls;
			boundProgram = program;
			state.programBound(program);
		}
		if (state.needsActiveTexture(textureUnit)) {
			++activeTextureCalls;
			activeTexture = textureUnit;
			state.activeTextureSelected(textureUnit);
		}
	}
};

int main() {
	MockGL gl;
	for (int i = 0; i < 10000; ++i) gl.draw(7, 0x84C0u);
	assert(gl.boundProgram == 7 && gl.activeTexture == 0x84C0u);
	assert(gl.programCalls == 1 && gl.activeTextureCalls == 1);

	// Context state is unknown after recreation, so both calls must be restored.
	gl.state.invalidate();
	gl.draw(7, 0x84C0u);
	assert(gl.programCalls == 2 && gl.activeTextureCalls == 2);

	// A program change remains observable and correctly updates the cache.
	gl.draw(8, 0x84C0u);
	assert(gl.boundProgram == 8 && gl.programCalls == 3);
	gl.draw(8, 0x84C0u);
	assert(gl.programCalls == 3 && gl.activeTextureCalls == 2);
	return 0;
}
