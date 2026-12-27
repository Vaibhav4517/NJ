const { randomBytes } = require("node:crypto");
const { Secret, TOTP } = require("otpauth");
const secret = new Secret({ size: 20 });
const password = randomBytes(18).toString("base64url");
const totp = new TOTP({
  issuer: "Cellar Counter",
  label: "Store administrator",
  secret,
});
console.log("Save these two lines in your private .env file:\n");
console.log(
  "ADMIN_PASSWORD=" + password + "\nADMIN_TOTP_SECRET=" + secret.base32,
);
console.log(
  "\nIn your authenticator, add a time-based account using the secret above, or import this URI:\n" +
    totp.toString(),
);
