import jwt from "jsonwebtoken";

// Secrets come only from the environment. A missing value stops startup instead of falling back to a
// value published in the repository (18/12/2026). Read on each use: Workers fill process.env per deployment.
function requiredSecret(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is not set. Configure it before starting the API.`);
  return value;
}

export const accessTokenSecret = () => requiredSecret("JWT_SECRET");
const refreshTokenSecret = () => requiredSecret("REFRESH_TOKEN_SECRET");

// Called at server start so a misconfigured deployment fails before accepting requests.
export function assertAuthSecrets() {
  accessTokenSecret();
  refreshTokenSecret();
}

const generateRefreshToken = (userId) => {
  const refreshToken = jwt.sign({ userId }, refreshTokenSecret(), {
    expiresIn: "7d", // Set the expiration time for the refresh token
  });
  return refreshToken;
};

const verifyRefreshToken = (token) => {
  try {
    const decoded = jwt.verify(token, refreshTokenSecret());
    return { success: true, userId: decoded.userId };
  } catch (err) {
    return {
      success: false,
    };
  }
};

export { generateRefreshToken, verifyRefreshToken };
