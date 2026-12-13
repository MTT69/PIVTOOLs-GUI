import { describe, expect, it } from "vitest";
import { PIVRAW_IMAGE_FORMAT, cameraCountReadOnly, imageFormatForType, showsPatternBoxes } from "@/lib/imagePatterns";
import { buildSetupPayload, imageTypeDefaults } from "@/lib/sourceDiagnosis";

const CONFIG = { paths: { source_paths: ["/data/run1"] }, images: { start_index: 1 } };

describe("showsPatternBoxes", () => {
  it("shows the typed pattern boxes for image sequences, .cine and .im7", () => {
    for (const type of ["standard", "cine", "lavision_im7"]) {
      expect(showsPatternBoxes(type)).toBe(true);
    }
  });

  it("shows none for an acquisition run or a LaVision .set, whose files are not typed", () => {
    expect(showsPatternBoxes("pivraw")).toBe(false);
    expect(showsPatternBoxes("lavision_set")).toBe(false);
  });
});

describe("cameraCountReadOnly", () => {
  it("is read-only for an acquisition run, whose cameras come from the run folder", () => {
    expect(cameraCountReadOnly("pivraw")).toBe(true);
  });

  it("stays editable for every other image type", () => {
    for (const type of ["standard", "cine", "lavision_set", "lavision_im7"]) {
      expect(cameraCountReadOnly(type)).toBe(false);
    }
  });
});

describe("the .pivraw type always carries the fixed pattern", () => {
  it("is the recorder's file names, %d the camera number", () => {
    expect(PIVRAW_IMAGE_FORMAT).toBe("Camera%d.pivraw");
  });

  it("is what a save writes, whatever the pattern boxes last held", () => {
    expect(imageFormatForType("pivraw", ["B%05d_A.tif", "B%05d_B.tif"])).toEqual([PIVRAW_IMAGE_FORMAT]);
    expect(imageFormatForType("pivraw", [])).toEqual([PIVRAW_IMAGE_FORMAT]);
  });

  it("leaves every other type's typed patterns as typed", () => {
    expect(imageFormatForType("standard", ["B%05d_A.tif", "B%05d_B.tif"])).toEqual(["B%05d_A.tif", "B%05d_B.tif"]);
    expect(imageFormatForType("cine", ["Camera%d.cine"])).toEqual(["Camera%d.cine"]);
  });

  it("is what choosing the type in the dropdown writes", () => {
    expect(imageTypeDefaults("pivraw", 0).image_format).toEqual([PIVRAW_IMAGE_FORMAT]);
  });

  it("is what a source fill or suggestion naming the type writes", () => {
    expect(buildSetupPayload({ image_type: "pivraw" }, CONFIG, 0).images?.image_format).toEqual([PIVRAW_IMAGE_FORMAT]);
    expect(buildSetupPayload({ image_type: "pivraw", image_format: [PIVRAW_IMAGE_FORMAT] }, CONFIG, 0)
      .images?.image_format).toEqual([PIVRAW_IMAGE_FORMAT]);
  });

  it("refuses a fill or suggestion pairing the type with any other pattern", () => {
    expect(() => buildSetupPayload({ image_type: "pivraw", image_format: ["Camera1.pivraw"] }, CONFIG, 0))
      .toThrow(/Camera%d\.pivraw/);
  });
});
