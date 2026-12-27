#pragma once

#include <cstdint>

namespace openlr2_web {

// Tracks only GL state that this renderer owns and changes in DrawVerts.
// Call invalidate() if a future path changes either state directly.
class DrawStateCache {
public:
	bool needsProgram(uint32_t program) const { return !programValid_ || program_ != program; }
	bool needsActiveTexture(uint32_t unit) const { return !textureUnitValid_ || textureUnit_ != unit; }
	void programBound(uint32_t program) { program_ = program; programValid_ = true; }
	void activeTextureSelected(uint32_t unit) { textureUnit_ = unit; textureUnitValid_ = true; }
	void invalidate() { programValid_ = false; textureUnitValid_ = false; }

private:
	uint32_t program_ = 0;
	uint32_t textureUnit_ = 0;
	bool programValid_ = false;
	bool textureUnitValid_ = false;
};

} // namespace openlr2_web
