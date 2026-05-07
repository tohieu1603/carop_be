import { Router } from 'express';
import { authRequired } from '../../http/middlewares/auth.js';
import * as ctrl from './upload.controller.js';

export const uploadRouter = Router();

uploadRouter.post('/sign', authRequired, ctrl.postSignUpload);
