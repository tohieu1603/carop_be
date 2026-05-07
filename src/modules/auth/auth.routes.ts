import { Router } from 'express';
import * as ctrl from './auth.controller.js';
import { authRequired } from '../../http/middlewares/auth.js';
import {
  limitRegister,
  limitVerifyOtp,
  limitLogin,
  limitForgot,
  limitReset,
} from '../../lib/rate-limit.js';

export const authRouter = Router();

authRouter.post('/register', limitRegister, ctrl.postRegister);
authRouter.post('/verify-otp', limitVerifyOtp, ctrl.postVerifyOtp);
authRouter.post('/login', limitLogin, ctrl.postLogin);
authRouter.post('/refresh', ctrl.postRefresh);
authRouter.post('/logout', ctrl.postLogout);
authRouter.post('/logout-all', authRequired, ctrl.postLogoutAll);
authRouter.post('/forgot', limitForgot, ctrl.postForgot);
authRouter.post('/reset', limitReset, ctrl.postReset);
authRouter.post('/change-password/request-otp', authRequired, ctrl.postChangePasswordOtp);
authRouter.post('/change-password', authRequired, ctrl.postChangePassword);
authRouter.get('/me', authRequired, ctrl.getMe);
