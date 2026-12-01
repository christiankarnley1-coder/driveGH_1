const cloudinary = require("cloudinary").v2;

require("dotenv").config();

const required = [
  "CLOUDINARY_CLOUD_NAME",
  "CLOUDINARY_API_KEY",
  "CLOUDINARY_API_SECRET"
];

for (const key of required) {
  if (!process.env[key]) {
    throw new Error(`${key} is missing from environment variables.`);
  }
}

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
  secure: true
});

const MAX_IMAGE_SIZE = 10 * 1024 * 1024;

const validateImage = dataUri => {
  if (typeof dataUri !== "string") {
    throw new Error("Image must be a Base64 data URI.");
  }

  const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUri);

  if (!match) {
    throw new Error("Only JPEG, PNG and WebP images are allowed.");
  }

  const declaredType = match[1];
  const encoded = match[2];
  const buffer = Buffer.from(encoded, "base64");

  if (!buffer.length) {
    throw new Error("Image is empty or invalid.");
  }

  if (buffer.length > MAX_IMAGE_SIZE) {
    throw new Error("Image exceeds the 10 MB size limit.");
  }

  if (buffer.toString("base64") !== encoded) {
    throw new Error("Invalid Base64 image data.");
  }

  const isJPEG =
    buffer.length >= 3 &&
    buffer[0] === 0xFF &&
    buffer[1] === 0xD8 &&
    buffer[2] === 0xFF;

  const isPNG =
    buffer.length >= 8 &&
    buffer.subarray(0, 8).equals(
      Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
    );

  const isWebP =
    buffer.length >= 12 &&
    buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.toString("ascii", 8, 12) === "WEBP";

  const valid =
    (declaredType === "jpeg" && isJPEG) ||
    (declaredType === "png" && isPNG) ||
    (declaredType === "webp" && isWebP);

  if (!valid) {
    throw new Error("Image content does not match its declared format.");
  }

  return buffer;
};

const uploadImage = async (dataUri, folder = "drivegh") => {
  validateImage(dataUri);

  return cloudinary.uploader.upload(dataUri, {
    folder,
    resource_type: "image",
    allowed_formats: ["jpg", "jpeg", "png", "webp"],
    transformation: [
      { width: 1600, height: 1600, crop: "limit" },
      { quality: "auto" },
      { fetch_format: "auto" }
    ]
  });
};

const deleteImage = async publicId => {
  if (!publicId || typeof publicId !== "string") return;

  return cloudinary.uploader.destroy(publicId, {
    resource_type: "image",
    invalidate: true
  });
};

module.exports = {
  cloudinary,
  uploadImage,
  deleteImage
};