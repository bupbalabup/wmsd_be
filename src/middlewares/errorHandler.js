import { ApiError, ERROR_CODES } from "../shared/utils/ApiError.js";
import { recordError } from "../shared/utils/errorLog.js";

// Keep domain messages and machine-readable codes. Diagnostics belong in the server log.
const invalid = "Thông tin chưa hợp lệ. Hãy kiểm tra lại các mục đã nhập.";
const unexpected = "Chưa thể xử lý yêu cầu. Hãy tải lại dữ liệu và kiểm tra kết quả trước khi thử lại.";
const internalText = /(?:\b(?:Mongo\w*|Mongoose|CastError|TypeError|Error|Exception|JSON|JWT|token|NaN|undefined|ObjectId|E11000|Cloudinary|SMTP_HOST|MAIL_FROM|ZodError|idempotencyKey|expectedVersion|requestId)\b|is not a function|validation failed|(?:body|params|query)\.|https?:\/\/|\/(?:src|api)\/|<[^>]+>)/i;
function readable(text, fallback) {
  return typeof text === "string" && text.length <= 600 && /[À-ÖØ-öø-ÿĂăĐđĨĩŨũƠơƯưẠ-ỹ]/u.test(text) &&
    !internalText.test(text) ? text : fallback;
}

function publicMessage(error, fields) {
  if (fields?.length) return readable(error.message, fields[0].message);
  if (error.code === ERROR_CODES.OPERATION_CONFLICT) return "Yêu cầu này đã được dùng cho nội dung khác. Hãy tải lại chứng từ.";
  if (error.statusCode === 401) return readable(error.message, "Vui lòng đăng nhập để tiếp tục.");
  if (error.statusCode === 403) return readable(error.message, "Bạn chưa có quyền thực hiện thao tác này.");
  if (error.statusCode === 404) return readable(error.message, "Không tìm thấy dữ liệu. Hãy tải lại danh sách.");
  if (error.statusCode === 409) return readable(error.message, "Dữ liệu đã thay đổi hoặc bị trùng. Hãy kiểm tra lại trước khi lưu.");
  if (error.statusCode >= 500) {
    if (/email|SMTP_HOST/i.test(error.message)) return "Chưa gửi được email. Vui lòng thử lại sau.";
    if (/storage|Cloudinary|tệp|chứng cứ/i.test(error.message)) return "Chưa xử lý được tệp. Hãy kiểm tra tệp rồi thử lại.";
    if (/sổ chi tiết/i.test(error.message)) return "Số dư chưa khớp. Hãy báo quản lý kiểm tra trước khi dùng báo cáo.";
    if (/phiếu nhập kho/i.test(error.message)) return "Chưa tải đủ phiếu nhập kho. Hãy thu hẹp bộ lọc và thử lại.";
    return unexpected;
  }
  return readable(error.message, invalid);
}

export const errorHandler = (err, req, res, next) => {
  if (res.headersSent) {
    return next(err);
  }

  let error = err;
  if (!(error instanceof ApiError)) {
    if (err?.type === "entity.too.large" || err?.status === 413) {
      // body-parser reports the limit in bytes; only the import routes allow more than 1 MiB.
      const message = err.limit > 1024 * 1024
        ? "Dữ liệu gửi lên vượt quá giới hạn 8 MB, hãy tách file"
        : "Dữ liệu gửi lên vượt quá giới hạn 1 MiB";
      error = new ApiError(413, message, {
        code: ERROR_CODES.PAYLOAD_TOO_LARGE,
      });
    } else if (err?.name === "ZodError" || err?.name === "CastError") {
      error = new ApiError(400, invalid, { code: ERROR_CODES.VALIDATION });
    } else if (err?.code === "LIMIT_FILE_SIZE") {
      error = new ApiError(413, "Tệp quá lớn. Hãy chọn tệp nhỏ hơn.", { code: ERROR_CODES.PAYLOAD_TOO_LARGE });
    } else if (err?.code === 121) {
      // Do not expose MongoDB's rejected document or schema internals to a client.
      const missingWeight = err.errInfo?.details?.schemaRulesNotSatisfied?.some(
        rule => rule.missingProperties?.includes("unitWeightKg"),
      );
      error = new ApiError(400, missingWeight
        ? "Hãy bổ sung khối lượng cho sản phẩm trước khi tiếp tục"
        : invalid, { code: ERROR_CODES.VALIDATION });
    } else if (err?.code === 11000) {
      error = new ApiError(409, err.keyPattern?.isActive
        ? "Chỉ một kho được hoạt động tại một thời điểm"
        : "Dữ liệu đã tồn tại", { code: ERROR_CODES.DUPLICATE });
    } else if (err instanceof SyntaxError && err.status === 400) {
      error = new ApiError(400, "Không đọc được dữ liệu đã gửi. Hãy kiểm tra rồi thử lại.", {
        code: ERROR_CODES.VALIDATION,
      });
    } else {
      const statusCode =
        error.statusCode || (error.name === "ValidationError" ? 400 : 500);
      const message = statusCode >= 500 ? unexpected : invalid;
      error = new ApiError(statusCode, message);
      error.stack = err.stack;
    }
  }

  const { statusCode, code, details } = error;
  const fieldErrors = error.fieldErrors?.map(({ path, field, sheet, index, message }) => ({
    path, field, sheet, index, message: readable(message, "Hãy kiểm tra lại thông tin ở mục này."),
  }));
  const message = publicMessage(error, fieldErrors);
  const response = {
    success: false,
    message,
    ...(code && { code }),
    ...(fieldErrors && { fieldErrors }),
    ...(statusCode < 500 && details != null && { details }),
  };

  if (statusCode >= 500) {
    console.error(err);
    // Grouped in error_logs for the administrator's monitoring screen; never blocks the response.
    void recordError({ source: "HTTP", error: err, statusCode, method: req?.method, path: req?.originalUrl, userId: req?.user?._id });
  }

  return res.status(statusCode).json(response);
};
